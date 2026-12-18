import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MemoryStore } from '../lib/store.js';
import { estimateTokens, fitSectionAware, renderSnapshot } from '../lib/snapshot.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-mimo-snapshot-test-'));

test('section-aware budget keeps every heading and instruction while truncating bodies', () => {
  const text = [
    '# Session checkpoint', 'Topic: 预算测试', '',
    '## §1 Active intent', '_instruction one_', 'A'.repeat(260), '',
    '## §2 Next action', '_instruction two_', 'B'.repeat(260), '',
    '## §3 Live resources', '_instruction three_', 'C'.repeat(260),
  ].join('\n');
  const full = estimateTokens(text);
  const budget = 120;
  assert.ok(full > budget);
  const fitted = fitSectionAware(text, budget);
  for (const heading of ['## §1 Active intent', '## §2 Next action', '## §3 Live resources']) assert.match(fitted, new RegExp(heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(fitted, /_instruction one_/);
  assert.match(fitted, /_instruction three_/);
  assert.match(fitted, /已截断/);
  assert.ok(fitted.length < text.length);
  assert.ok(estimateTokens(fitted) <= budget + 4, `estimated ${estimateTokens(fitted)} vs budget ${budget}`);
});

test('estimateTokens charges CJK more conservatively than Latin text', () => {
  assert.ok(estimateTokens('中文记忆') > estimateTokens('abcd'));
  assert.equal(estimateTokens(''), 0);
});

test('bounded snapshot carries checkpoint, project, global, notes and task progress in priority order', () => {
  const root = tmp();
  const store = new MemoryStore(root);
  try {
    const projectId = 'abc123abc123';
    const sessionId = 'session-snapshot';
    store.write({ scope: 'projects', scopeId: projectId, key: 'MEMORY' }, '# Project\n\n## Rules\n\n- 项目规则正文。\n');
    store.write({ scope: 'global', scopeId: '', key: 'MEMORY' }, '# Global\n\n## Rules\n\n- 全局偏好正文。\n');
    store.write({ scope: 'sessions', scopeId: sessionId, key: 'checkpoint' }, '# Session checkpoint\nTopic: 快照测试\n\n## §1 Active intent\n- 继续优化。\n');
    store.write({ scope: 'sessions', scopeId: sessionId, key: 'notes' }, '# Notes\n\n- 笔记正文。\n');
    store.write({ scope: 'sessions', scopeId: sessionId, key: 'tasks/T1/progress' }, '# T1 progress\n\n- 任务进度正文。\n');
    const text = renderSnapshot(store, { projectId, sessionId, budget: 10000 });
    const markers = ['本会话检查点', '项目长期记忆', '全局长期记忆', '本会话暂存笔记', '本会话任务进度'];
    const positions = markers.map(m => text.indexOf(m));
    for (let i = 0; i < positions.length; i++) assert.ok(positions[i] >= 0, `missing ${markers[i]}`);
    assert.deepEqual([...positions].sort((a, b) => a - b), positions, 'sections stay in priority order');
    assert.match(text, /任务进度正文/);
    assert.match(text, /笔记正文/);
    assert.match(text, /项目规则正文/);
    assert.match(text, /全局偏好正文/);
  } finally { store.close(); fs.rmSync(root, { recursive: true, force: true }); }
});
