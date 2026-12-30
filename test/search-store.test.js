import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MemoryStore } from '../lib/store.js';
import { buildSearchIndexText, buildFtsQuery, restoreSearchSnippet } from '../lib/search.js';
import { memoryPath, projectIdFor } from '../lib/paths.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-mimo-memory-test-'));

test('CJK unigram indexing keeps Chinese substring search and Latin words', () => {
  const store = new MemoryStore(tmp());
  try {
    store.write({ scope: 'projects', scopeId: 'abc123abc123', key: 'MEMORY' }, '# 项目记忆\n\n- 用户偏好：使用 pnpm 管理依赖，不要使用 npm。\n- 这是一个关于记忆系统检索的设计。\n');
    store.write({ scope: 'global', scopeId: '', key: 'MEMORY' }, '# 全局记忆\n\n- 回答使用简体中文。\n');
    const r = store.search('记忆 检索');
    assert.equal(r.results.length, 2, 'OR query also matches the common term in global memory');
    assert.equal(r.results[0].scope, 'projects');
    assert.equal(r.results[0].type, 'memory');
    assert.match(r.results[0].snippet, /记忆/);
    assert.match(r.results[0].snippet, /\*\*/);
    const latin = store.search('pnpm');
    assert.equal(latin.results.length, 1);
    assert.equal(store.search('记忆检索').results.length, 0, 'a phrase made only of adjacent unigrams should still require adjacency');
    assert.equal(store.search('简体').results.length, 1);
    assert.equal(store.search('简体', { scope: 'global' }).results.length, 1);
    assert.equal(store.search('简体', { scope: 'projects', scopeId: 'abc123abc123' }).results.length, 0);
  } finally { store.close(); }
});

test('reconcile indexes disk writes, updates changed files and prunes deleted ones', () => {
  const root = tmp();
  const store = new MemoryStore(root);
  try {
    const loc = { scope: 'sessions', scopeId: 'sess-1', key: 'checkpoint' };
    const file = memoryPath(root, loc);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '# Session checkpoint\nTopic: 首次记录\n\n内容 alpha\n');
    let r = store.search('alpha');
    assert.equal(r.results.length, 1);
    fs.writeFileSync(file, '# Session checkpoint\nTopic: 第二次记录\n\n内容 beta\n');
    r = store.search('beta');
    assert.equal(r.results.length, 1);
    assert.equal(store.search('alpha').results.length, 0);
    fs.unlinkSync(file);
    r = store.search('beta');
    assert.equal(r.results.length, 0);
  } finally { store.close(); }
});

test('path traversal and invalid identifiers are rejected', () => {
  const root = tmp();
  assert.throws(() => memoryPath(root, { scope: 'projects', scopeId: '../x', key: 'MEMORY' }));
  assert.throws(() => memoryPath(root, { scope: 'global', scopeId: '', key: '../../etc/passwd' }));
  assert.throws(() => memoryPath(root, { scope: 'global', scopeId: '', key: 'x\\y' }));
  const id = projectIdFor(process.cwd());
  assert.match(id, /^[0-9a-f]{12}$/);
});

test('FTS query quotes user syntax and snippet restoration removes injected separators', () => {
  assert.equal(buildFtsQuery('   '), null);
  const q = buildFtsQuery('foo "bar" (baz) OR');
  assert.equal(q, '"foo" OR "bar" OR "baz" OR "OR"');
  assert.equal(buildSearchIndexText('abc中文123'), 'abc 中 文 123');
  const body = 'abc 中文 内容';
  // Snippets come from SQLite over body_idx, where every Han character is separated.
  assert.equal(restoreSearchSnippet(body, '\u0001中 文\u0002 内 容'), '**中文** 内容');
});

test('list browses memories with filters and pagination without returning full bodies', () => {
  const root = tmp();
  const store = new MemoryStore(root);
  try {
    store.write({ scope: 'projects', scopeId: 'p1', key: 'MEMORY' }, '# Project memory\n\n- full-body-marker 项目规则\n');
    store.write({ scope: 'projects', scopeId: 'p1', key: 'memory-extra' }, '# Extra\n\n- 补充记忆\n');
    store.write({ scope: 'global', scopeId: '', key: 'MEMORY' }, '# Global\n\n- 全局偏好\n');
    store.write({ scope: 'sessions', scopeId: 's1', key: 'notes' }, '# Notes\n\n- 会话笔记\n');
    store.write({ scope: 'sessions', scopeId: 's1', key: 'memory' }, '# Session memory\n\n- 会话级自由记忆\n');
    const all = store.list({ limit: 2 });
    assert.equal(all.total, 5);
    assert.equal(all.entries.length, 2);
    assert.equal(all.entries[0].body, undefined);
    assert.ok(all.entries.some(entry => entry.preview.includes('full-body-marker')) || store.list({ key: 'MEMORY', scope: 'projects', scopeId: 'p1' }).entries[0].preview.includes('full-body-marker'));
    const page = store.list({ limit: 2, offset: 2 });
    assert.equal(page.total, 5);
    assert.equal(page.offset, 2);
    const project = store.list({ scope: 'projects', scopeId: 'p1', type: 'memory' });
    assert.equal(project.total, 2);
    const one = store.list({ scope: 'projects', scopeId: 'p1', key: 'memory' });
    assert.equal(one.total, 1);
    assert.equal(one.entries[0].key, 'MEMORY');
    assert.match(one.entries[0].preview, /full-body-marker/);
    const sessionKey = store.list({ scope: 'sessions', scopeId: 's1', key: 'memory' });
    assert.equal(sessionKey.total, 1);
    assert.equal(sessionKey.entries[0].key, 'memory');
    assert.equal(store.list({ key: 'memory' }).total, 3);
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('history lists tracked backups and restore is reversible, including deleted memories', () => {
  const root = tmp();
  const store = new MemoryStore(root);
  const loc = { scope: 'projects', scopeId: 'p1', key: 'MEMORY' };
  const now = Date.now();
  try {
    store.write(loc, 'v1\n');
    store.write(loc, 'v2\n', { backup: true, now: now + 1 });
    store.write(loc, 'v3\n', { backup: true, now: now + 2 });
    let history = store.listBackups({ scope: 'projects', scopeId: 'p1', key: 'memory' });
    assert.equal(history.total, 2);
    assert.equal(history.untracked, 0);
    assert.equal(history.entries[0].kind, 'memory');
    assert.equal(store.readBackup(history.entries[0].id).content, 'v2\n');
    assert.equal(store.readBackup(history.entries[1].id).content, 'v1\n');

    const restored = store.restoreBackup(history.entries[0].id, { now: now + 3 });
    assert.equal(restored.restored, true);
    assert.equal(store.read(loc), 'v2\n');
    assert.ok(restored.previousBackup);
    assert.equal(fs.readFileSync(restored.previousBackup, 'utf8'), 'v3\n');
    history = store.listBackups();
    assert.equal(history.total, 3);
    assert.equal(history.entries[0].kind, 'restore');
    const unchanged = store.restoreBackup(restored.source, { now: now + 4 });
    assert.equal(unchanged.unchanged, true);
    assert.equal(store.listBackups().total, 3);

    store.remove(loc, { backup: true, now: now + 5 });
    assert.equal(store.read(loc), undefined);
    history = store.listBackups();
    assert.equal(history.total, 4);
    const removed = history.entries.find(entry => entry.kind === 'removed');
    assert.ok(removed);
    const resurrected = store.restoreBackup(removed.id, { now: now + 6 });
    assert.equal(resurrected.restored, true);
    assert.equal(resurrected.previousBackup, null);
    assert.equal(store.read(loc), 'v2\n');

    fs.writeFileSync(path.join(root, 'backups', 'memory', 'legacy-MEMORY.md'), 'legacy\n');
    history = store.listBackups();
    assert.equal(history.total, 4);
    assert.ok(history.untracked >= 1);
    assert.throws(() => store.readBackup('backups/memory/legacy-MEMORY.md'), /缺少受管元数据/);
    assert.throws(() => store.readBackup('backups/memory/../../MEMORY.md'), /不合法/);
    assert.throws(() => store.readBackup('../outside.md'), /不合法/);
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('memory reads, writes and backup directories never follow symlinks', t => {
  const root = tmp();
  const outside = tmp();
  const store = new MemoryStore(root);
  const links = [];
  const removeLink = link => {
    try { fs.unlinkSync(link); }
    catch (error) {
      if (error?.code === 'ENOENT') return;
      if (error?.code === 'EPERM' || error?.code === 'EISDIR') { fs.rmdirSync(link); return; }
      throw error;
    }
  };
  try {
    const outsideProject = path.join(outside, 'project');
    fs.mkdirSync(outsideProject, { recursive: true });
    fs.writeFileSync(path.join(outsideProject, 'MEMORY.md'), 'outside secret\n');
    fs.mkdirSync(path.join(root, 'projects'), { recursive: true });
    const scopeLink = path.join(root, 'projects', 'linked');
    try { fs.symlinkSync(outsideProject, scopeLink, process.platform === 'win32' ? 'junction' : 'dir'); }
    catch (error) {
      if (['EPERM', 'EACCES', 'ENOTSUP'].includes(error?.code)) { t.skip(`symlink creation unavailable: ${error.code}`); return; }
      throw error;
    }
    links.push(scopeLink);
    assert.throws(() => store.read({ scope: 'projects', scopeId: 'linked', key: 'MEMORY' }), /符号链接/);
    assert.throws(() => store.write({ scope: 'projects', scopeId: 'linked', key: 'MEMORY' }, 'overwrite\n'), /符号链接/);
    assert.equal(store.search('secret').results.length, 0);
    assert.equal(fs.readFileSync(path.join(outsideProject, 'MEMORY.md'), 'utf8'), 'outside secret\n');
    removeLink(scopeLink);
    links.splice(links.indexOf(scopeLink), 1);

    const globalLoc = { scope: 'global', scopeId: '', key: 'MEMORY' };
    store.write(globalLoc, 'old\n');
    const outsideBackups = path.join(outside, 'backups');
    fs.mkdirSync(outsideBackups, { recursive: true });
    const backupLink = path.join(root, 'backups');
    fs.symlinkSync(outsideBackups, backupLink, process.platform === 'win32' ? 'junction' : 'dir');
    links.push(backupLink);
    assert.throws(() => store.write(globalLoc, 'new\n', { backup: true }), /符号链接/);
    assert.equal(store.read(globalLoc), 'old\n');
  } finally {
    for (const link of links) { try { removeLink(link); } catch {} }
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('a failed backup write aborts overwrite and deletion instead of losing the old memory', () => {
  const root = tmp();
  const store = new MemoryStore(root);
  const loc = { scope: 'global', scopeId: '', key: 'MEMORY' };
  try {
    store.write(loc, 'safe old\n');
    fs.writeFileSync(path.join(root, 'backups'), 'not a directory\n');
    assert.throws(() => store.write(loc, 'must not be written\n', { backup: true }));
    assert.equal(store.read(loc), 'safe old\n');
    assert.throws(() => store.remove(loc, { backup: true }));
    assert.equal(store.read(loc), 'safe old\n');
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
