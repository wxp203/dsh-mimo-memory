import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { buildFtsQuery, buildSearchIndexText, restoreSearchSnippet, MARK_START, MARK_END, MARK_ELLIPSIS } from './search.js';
import { locatorFor, SCOPE_NAMES, walkMarkdown, memoryPath, safeId, safeKey, detectType } from './paths.js';

const sqlite = () => {
  const mod = process.getBuiltinModule?.('node:sqlite');
  if (!mod?.DatabaseSync) throw new Error('此 DSH 运行时没有内置 node:sqlite，无法启用 MiMo 记忆检索。');
  return mod;
};

export class MemoryStore {
  constructor(root) {
    this.root = path.resolve(root);
    this.revision = 0;
    fs.mkdirSync(this.root, { recursive: true });
    this.db = new (sqlite().DatabaseSync)(path.join(this.root, 'index.sqlite'));
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS docs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        path TEXT NOT NULL UNIQUE,
        scope TEXT NOT NULL,
        scope_id TEXT NOT NULL DEFAULT '',
        type TEXT NOT NULL,
        key TEXT NOT NULL,
        body TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        mtime_ms INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(body_idx, tokenize='unicode61');
      CREATE INDEX IF NOT EXISTS docs_scope_idx ON docs(scope, scope_id);
      CREATE INDEX IF NOT EXISTS docs_type_idx ON docs(type);
      CREATE TABLE IF NOT EXISTS index_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    this.closed = false;
  }

  reconcile() {
    this.assertOpen();
    const disk = walkMarkdown(this.root);
    let indexed = 0;
    let pruned = 0;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const rows = this.db.prepare('SELECT id, path, fingerprint FROM docs').all();
      const known = new Map(rows.map(row => [row.path, row]));
      const present = new Set(disk);
      for (const abs of disk) {
        let stat;
        try { stat = fs.statSync(abs); } catch (error) {
          if (error?.code === 'ENOENT') continue;
          throw error;
        }
        if (!stat.isFile()) continue;
        const fingerprint = `${stat.size}-${stat.mtimeMs}`;
        const prior = known.get(abs);
        if (prior && prior.fingerprint === fingerprint) continue;
        const loc = locatorFor(this.root, abs);
        if (!loc) continue;
        let body;
        try { body = fs.readFileSync(abs, 'utf8'); } catch (error) {
          if (error?.code === 'ENOENT') continue;
          throw error;
        }
        const bodyIdx = buildSearchIndexText(body);
        let id;
        if (prior) {
          id = Number(prior.id);
          this.db.prepare(`UPDATE docs SET scope=?, scope_id=?, type=?, key=?, body=?, fingerprint=?, mtime_ms=?, updated_at=? WHERE id=?`)
            .run(loc.scope, loc.scopeId, loc.type, loc.key, body, fingerprint, Math.floor(stat.mtimeMs), Date.now(), id);
        } else {
          const info = this.db.prepare(`INSERT INTO docs(path,scope,scope_id,type,key,body,fingerprint,mtime_ms,updated_at) VALUES (?,?,?,?,?,?,?,?,?)`)
            .run(abs, loc.scope, loc.scopeId, loc.type, loc.key, body, fingerprint, Math.floor(stat.mtimeMs), Date.now());
          id = Number(info.lastInsertRowid);
        }
        this.db.prepare('DELETE FROM docs_fts WHERE rowid=?').run(id);
        this.db.prepare('INSERT INTO docs_fts(rowid, body_idx) VALUES (?, ?)').run(id, bodyIdx);
        indexed++;
      }
      for (const row of rows) {
        if (present.has(row.path)) continue;
        const id = Number(row.id);
        this.db.prepare('DELETE FROM docs_fts WHERE rowid=?').run(id);
        this.db.prepare('DELETE FROM docs WHERE id=?').run(id);
        pruned++;
      }
      this.db.exec('COMMIT');
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw error;
    }
    if (indexed > 0 || pruned > 0) this.revision++;
    return { indexed, pruned, total: disk.length };
  }

  /** BM25 search over all persisted Markdown memories. Scores are converted to higher-is-better. */
  search(query, options = {}) {
    this.assertOpen();
    if (typeof query !== 'string' || !query.trim()) return { query: '', results: [], total: 0 };
    if (options.reconcile !== false) this.reconcile();
    const fts = buildFtsQuery(query);
    if (!fts) return { query, results: [], total: 0 };
    const limit = Math.max(1, Math.min(50, Math.floor(Number(options.limit) || 10)));
    const floorRatio = Math.max(0, Number.isFinite(Number(options.scoreFloor)) ? Number(options.scoreFloor) : 0.15);
    const where = [];
    const params = [];
    if (options.scope !== undefined) {
      if (!SCOPE_NAMES.includes(options.scope)) throw new Error('未知的记忆作用域');
      where.push('d.scope = ?');
      params.push(options.scope);
    }
    if (options.scopeId !== undefined) {
      where.push('d.scope_id = ?');
      params.push(String(options.scopeId));
    }
    if (options.type !== undefined) {
      where.push('d.type = ?');
      params.push(String(options.type));
    }
    const whereSql = where.length ? ` AND ${where.join(' AND ')}` : '';
    const fetchLimit = Math.min(limit * 3, 150);
    const sql = `
      SELECT d.id, d.path, d.scope, d.scope_id, d.type, d.key, d.body, d.updated_at,
             snippet(docs_fts, 0, ?, ?, ?, 32) AS snippet, bm25(docs_fts) AS rank
      FROM docs_fts JOIN docs d ON d.id = docs_fts.rowid
      WHERE docs_fts MATCH ? ${whereSql}
      ORDER BY rank LIMIT ?`;
    const rows = this.db.prepare(sql).all(MARK_START, MARK_END, MARK_ELLIPSIS, fts, ...params, fetchLimit);
    if (!rows.length) return { query, results: [], total: 0 };
    const mapped = rows.map(row => ({
      id: Number(row.id), path: row.path, scope: row.scope, scopeId: row.scope_id, type: row.type,
      key: row.key, score: -Number(row.rank), snippet: restoreSearchSnippet(row.body, row.snippet),
      updatedAt: row.updated_at,
    }));
    const top = mapped[0].score;
    const results = mapped.filter((row, i) => i === 0 || row.score >= top * floorRatio);
    if (results.length === 0) results.push(mapped[0]);
    return { query, results: results.slice(0, limit), total: mapped.length };
  }

  stats() {
    this.assertOpen();
    this.reconcile();
    const rows = this.db.prepare('SELECT scope, scope_id AS scopeId, type, COUNT(*) AS count, SUM(LENGTH(body)) AS chars FROM docs GROUP BY scope, scope_id, type ORDER BY scope, scope_id, type').all();
    return rows.map(row => ({ scope: row.scope, scopeId: row.scopeId, type: row.type, count: Number(row.count), chars: Number(row.chars || 0) }));
  }

  read(locator) {
    const abs = memoryPath(this.root, locator);
    try { return fs.readFileSync(abs, 'utf8'); }
    catch (error) { if (error?.code === 'ENOENT') return undefined; throw error; }
  }

  /** Atomic UTF-8 write. Backups live outside the indexed scopes. */
  write(locator, content, options = {}) {
    this.assertOpen();
    const abs = memoryPath(this.root, locator);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    let backup;
    if (options.backup) {
      try {
        const old = fs.readFileSync(abs, 'utf8');
        const stamp = new Date(options.now ?? Date.now()).toISOString().replaceAll(':', '-').replaceAll('.', '-');
        const name = `${stamp}-${randomUUID().slice(0, 8)}-${path.basename(abs)}`;
        const dir = path.join(this.root, 'backups', options.backup === true ? 'memory' : String(options.backup));
        fs.mkdirSync(dir, { recursive: true });
        backup = path.join(dir, name);
        fs.writeFileSync(backup, old, { encoding: 'utf8', flag: 'wx' });
      } catch (error) { if (error?.code !== 'ENOENT') throw error; }
    }
    const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.${process.pid}.${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(tmp, content, 'utf8');
      fs.renameSync(tmp, abs);
    } catch (error) {
      try { fs.unlinkSync(tmp); } catch {}
      throw error;
    }
    this.reconcile();
    return { path: abs, backup };
  }

  remove(locator, options = {}) {
    this.assertOpen();
    const abs = memoryPath(this.root, locator);
    let backup;
    if (options.backup) {
      try {
        const old = fs.readFileSync(abs, 'utf8');
        const dir = path.join(this.root, 'backups', 'removed');
        fs.mkdirSync(dir, { recursive: true });
        backup = path.join(dir, `${Date.now()}-${path.basename(abs)}`);
        fs.writeFileSync(backup, old, { encoding: 'utf8', flag: 'wx' });
      } catch (error) { if (error?.code !== 'ENOENT') throw error; }
    }
    try { fs.unlinkSync(abs); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
    this.reconcile();
    return { path: abs, backup, removed: Boolean(backup) };
  }

  assertOpen() { if (this.closed) throw new Error('记忆存储已关闭'); }
  close() {
    if (this.closed) return;
    this.closed = true;
    try { this.db.close(); } catch {}
  }
}

export { memoryPath, safeId, safeKey, detectType };
