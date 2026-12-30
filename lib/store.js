import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { buildFtsQuery, buildSearchIndexText, restoreSearchSnippet, MARK_START, MARK_END, MARK_ELLIPSIS } from './search.js';
import { locatorFor, SCOPE_NAMES, walkMarkdown, memoryPath, safeId, safeKey, detectType, assertNoSymlink } from './paths.js';

const BACKUP_KINDS = ['checkpoints', 'memory', 'removed', 'restore'];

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

  /** Browse indexed memory files without a keyword. Bodies are returned as short previews only. */
  list(options = {}) {
    this.assertOpen();
    if (options.reconcile !== false) this.reconcile();
    const where = [];
    const params = [];
    if (options.scope !== undefined) {
      if (!SCOPE_NAMES.includes(options.scope)) throw new Error('未知的记忆作用域');
      where.push('scope = ?');
      params.push(options.scope);
    }
    if (options.scopeId !== undefined) {
      where.push('scope_id = ?');
      params.push(String(options.scopeId));
    }
    if (options.type !== undefined) {
      where.push('type = ?');
      params.push(String(options.type));
    }
    if (options.key !== undefined) {
      const raw = String(options.key);
      const canonical = raw.toLowerCase() === 'memory' ? 'MEMORY' : raw;
      if (options.scope === 'sessions') {
        where.push('key = ?');
        params.push(raw);
      } else if (options.scope !== undefined || canonical === raw) {
        where.push('key = ?');
        params.push(canonical);
      } else {
        where.push('(key = ? OR key = ?)');
        params.push(raw, canonical);
      }
    }
    const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(100, Math.floor(Number(options.limit) || 20)));
    const offset = Math.max(0, Math.floor(Number(options.offset) || 0));
    const total = Number(this.db.prepare(`SELECT COUNT(*) AS count FROM docs${whereSql}`).get(...params)?.count || 0);
    const rows = this.db.prepare(`
      SELECT id, path, scope, scope_id, type, key, body, updated_at
      FROM docs${whereSql}
      ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
    return {
      total, offset, limit,
      entries: rows.map(row => ({
        id: Number(row.id), path: row.path, scope: row.scope, scopeId: row.scope_id,
        type: row.type, key: row.key, chars: String(row.body).length,
        preview: String(row.body).replace(/\s+/g, ' ').trim().slice(0, 200),
        updatedAt: row.updated_at,
      })),
    };
  }

  _canonicalLocator(locator) {
    const canonical = locatorFor(this.root, memoryPath(this.root, locator));
    if (!canonical) throw new Error('记忆定位不合法');
    return { scope: canonical.scope, scopeId: canonical.scopeId, key: canonical.key };
  }

  _backupId(absolute) {
    return path.relative(this.root, absolute).split(path.sep).join('/');
  }

  /** Write a backup plus a sidecar so the original locator is recoverable later. */
  _writeBackup(locator, content, kind, now) {
    const target = memoryPath(this.root, locator);
    const dir = path.join(this.root, 'backups', kind);
    assertNoSymlink(this.root, dir);
    fs.mkdirSync(dir, { recursive: true });
    assertNoSymlink(this.root, dir);
    const stamp = new Date(now).toISOString().replaceAll(':', '-').replaceAll('.', '-');
    const backupAbs = path.join(dir, `${stamp}-${randomUUID().slice(0, 8)}-${path.basename(target)}`);
    assertNoSymlink(this.root, backupAbs);
    const id = this._backupId(backupAbs);
    const meta = {
      version: 1,
      id,
      kind,
      createdAt: new Date(now).toISOString(),
      locator: this._canonicalLocator(locator),
      chars: content.length,
    };
    fs.writeFileSync(backupAbs, content, { encoding: 'utf8', flag: 'wx' });
    try {
      fs.writeFileSync(`${backupAbs}.json`, `${JSON.stringify(meta, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
      try { fs.unlinkSync(backupAbs); } catch {}
      throw error;
    }
    return backupAbs;
  }

  _readBackupMeta(id) {
    const parts = typeof id === 'string' ? id.split('/') : [];
    if (typeof id !== 'string' || id.length > 300 || parts.length !== 3 || parts[0] !== 'backups' || !BACKUP_KINDS.includes(parts[1])
      || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,220}\.md$/.test(parts[2])) {
      throw new Error('备份 ID 不合法；请使用 memory history 返回的 id');
    }
    const backupAbs = path.resolve(this.root, ...parts);
    const backupRoot = path.join(this.root, 'backups') + path.sep;
    if (!backupAbs.startsWith(backupRoot)) throw new Error('备份路径越界');
    assertNoSymlink(this.root, backupAbs);
    let stat;
    try { stat = fs.lstatSync(backupAbs); } catch (error) {
      if (error?.code === 'ENOENT') throw new Error('备份不存在');
      throw error;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('备份不是普通文件');
    const metaAbs = `${backupAbs}.json`;
    assertNoSymlink(this.root, metaAbs);
    let meta;
    try { meta = JSON.parse(fs.readFileSync(metaAbs, 'utf8')); } catch (error) {
      if (error?.code === 'ENOENT') throw new Error('该备份缺少受管元数据，无法安全恢复');
      if (error instanceof SyntaxError) throw new Error('该备份的元数据已损坏，无法安全恢复');
      throw error;
    }
    if (meta?.version !== 1 || meta.id !== id || meta.kind !== parts[1]
      || !meta.locator || !Number.isFinite(Date.parse(meta.createdAt))) {
      throw new Error('该备份的元数据不完整，无法安全恢复');
    }
    const locator = this._canonicalLocator(meta.locator);
    if (!parts[2].endsWith(`-${path.basename(memoryPath(this.root, locator))}`)) {
      throw new Error('备份文件与元数据不匹配，无法安全恢复');
    }
    return { id, abs: backupAbs, meta: { ...meta, locator }, locator };
  }

  /** List tracked backups, optionally narrowed to a scope/id/key; newest first. */
  listBackups(options = {}) {
    this.assertOpen();
    let untracked = 0;
    const found = [];
    for (const kind of BACKUP_KINDS) {
      const dir = path.join(this.root, 'backups', kind);
      let stat;
      try { stat = fs.lstatSync(dir); } catch (error) {
        if (error?.code === 'ENOENT') continue;
        throw error;
      }
      if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.md')) continue;
        const id = `backups/${kind}/${entry.name}`;
        let record;
        try { record = this._readBackupMeta(id); } catch { untracked++; continue; }
        const loc = record.locator;
        const type = detectType(loc.key);
        if (options.scope !== undefined && loc.scope !== options.scope) continue;
        if (options.scopeId !== undefined && loc.scopeId !== String(options.scopeId)) continue;
        if (options.key !== undefined) {
          const raw = String(options.key);
          const canonical = raw.toLowerCase() === 'memory' ? 'MEMORY' : raw;
          if (loc.key !== raw && loc.key !== canonical) continue;
        }
        if (options.type !== undefined && type !== String(options.type)) continue;
        found.push({
          id, createdAt: record.meta.createdAt, kind, scope: loc.scope, scopeId: loc.scopeId,
          key: loc.key, type, chars: Number(record.meta.chars || 0),
          path: memoryPath(this.root, loc),
        });
      }
    }
    found.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.id.localeCompare(a.id));
    const limit = Math.max(1, Math.min(100, Math.floor(Number(options.limit) || 20)));
    const offset = Math.max(0, Math.floor(Number(options.offset) || 0));
    return { total: found.length, offset, limit, entries: found.slice(offset, offset + limit), untracked };
  }

  readBackup(id) {
    this.assertOpen();
    const record = this._readBackupMeta(id);
    return { ...record, content: fs.readFileSync(record.abs, 'utf8') };
  }

  /** Restore a tracked backup to its original locator, first backing up the current file. */
  restoreBackup(id, options = {}) {
    this.assertOpen();
    const source = this.readBackup(id);
    const existing = this.read(source.locator);
    if (existing === source.content) {
      return { restored: false, unchanged: true, source: id, path: memoryPath(this.root, source.locator), previousBackup: null };
    }
    const written = this.write(source.locator, source.content, {
      backup: existing !== undefined ? 'restore' : false,
      now: options.now ?? Date.now(),
    });
    return {
      restored: true, unchanged: false, source: id, path: written.path,
      previousBackup: written.backup || null, chars: source.content.length,
    };
  }

  read(locator) {
    const abs = memoryPath(this.root, locator);
    assertNoSymlink(this.root, abs);
    try { return fs.readFileSync(abs, 'utf8'); }
    catch (error) { if (error?.code === 'ENOENT') return undefined; throw error; }
  }

  /** Atomic UTF-8 write. Backups live outside the indexed scopes. */
  write(locator, content, options = {}) {
    this.assertOpen();
    const abs = memoryPath(this.root, locator);
    assertNoSymlink(this.root, abs);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    assertNoSymlink(this.root, abs);
    let backup;
    if (options.backup) {
      let old;
      try {
        old = fs.readFileSync(abs, 'utf8');
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
      // Only a missing target may skip the backup; any failure while writing
      // the backup itself must abort the overwrite rather than lose old data.
      if (old !== undefined) {
        const kind = options.backup === true ? 'memory' : String(options.backup);
        if (!BACKUP_KINDS.includes(kind)) throw new Error('未知的备份类别');
        backup = this._writeBackup(locator, old, kind, options.now ?? Date.now());
      }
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
    assertNoSymlink(this.root, abs);
    let backup;
    if (options.backup) {
      let old;
      try {
        old = fs.readFileSync(abs, 'utf8');
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
      if (old !== undefined) backup = this._writeBackup(locator, old, 'removed', options.now ?? Date.now());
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
