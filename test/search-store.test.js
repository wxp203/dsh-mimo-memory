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
