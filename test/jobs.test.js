import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MemoryJobs, streamCompletion } from '../lib/jobs.js';
import { MemoryStore } from '../lib/store.js';
import { StateStore } from '../lib/state.js';
import { CHECKPOINT_SECTIONS } from '../lib/checkpoint-format.js';
import { resolveConfig, resolveThresholds } from '../lib/config.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-mimo-jobs-test-'));
const tmpOf = root => ({ config: { ...resolveConfig({ root }), checkpoint: { ...resolveConfig({ root }).checkpoint, timeoutMs: 10000, maxTokens: 0 }, dream: { ...resolveConfig({ root }).dream, timeoutMs: 10000, maxTokens: 0 }, distill: { ...resolveConfig({ root }).distill, timeoutMs: 10000, maxTokens: 0 } }, root, store: new MemoryStore(root), state: new StateStore(root), logger: { warn() {}, info() {} } });
const checkpointText = () => ['# Session checkpoint', 'Topic: 实现记忆插件', ...CHECKPOINT_SECTIONS.map((h, i) => `${h}\n\n${i === 0 ? '> 用户要求：实现记忆插件。' : i === 6 ? '- 发现：SQLite FTS5 支持 unicode61。' : '(none)'}`)].join('\n');
const fakeLlm = payload => ({ async *stream() { yield { type: 'text-delta', text: typeof payload === 'string' ? payload : JSON.stringify(payload) }; yield { type: 'finish', reason: { kind: 'stop' } }; } });
const fakeQuery = () => ({
  async filterSessions() { return [{ header: { id: 'session-a', cwd: process.cwd(), createdAt: Date.now(), parentSession: undefined, origin: undefined, delegationDepth: 0 } }]; },
  async readTitleSnapshots() { return [{ status: 'fulfilled', sessionId: 'session-a', value: { title: '测试会话' } }]; },
  async readSession() { return { inheritedEventCount: 0, events: [
    { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '请把部署步骤整理出来，并记住我们的规则：不要直接改生产。' }] } },
    { seq: 2, type: 'assistant/message', data: { message: { source: { kind: 'model' }, content: [{ type: 'text', text: '部署必须先在测试环境验证，再走审批发布。' }] } } },
    { seq: 3, type: 'tool/result', data: { message: { toolCallId: 'call-check', content: [{ type: 'text', text: 'tool result: deploy checklist verified' }] } } },
  ] }; },
});

test('checkpoint writer validates all 11 MiMo sections and writes atomically with backup', async () => {
  const root = tmp();
  const deps = tmpOf(root);
  const jobs = new MemoryJobs(deps);
  try {
    const r = await jobs.checkpoint({ projectId: 'abc123abc123', sessionId: 'session-a', route: { provider: 'p', model: 'm' }, llm: fakeLlm({ checkpoint: checkpointText(), memory: '# Project memory\n\n## Rules\n\n- 不要直接改生产。\n' }), transcript: '用户：实现记忆插件。' });
    assert.equal(r.ok, true);
    assert.ok(fs.existsSync(r.checkpointPath));
    assert.ok(fs.existsSync(r.memoryPath));
    assert.match(fs.readFileSync(r.checkpointPath, 'utf8'), /## §11 Open notes/);
    const bad = await jobs.checkpoint({ projectId: 'abc123abc123', sessionId: 'session-a', route: { provider: 'p', model: 'm' }, llm: fakeLlm({ checkpoint: '# Session checkpoint\nTopic: bad', memory: null }), transcript: '用户：x' }).catch(e => e);
    assert.ok(bad instanceof Error);
    assert.match(bad.message, /validation failed/);
    assert.match(fs.readFileSync(r.checkpointPath, 'utf8'), /## §11 Open notes/);
    const second = await jobs.checkpoint({ projectId: 'abc123abc123', sessionId: 'session-a', route: { provider: 'p', model: 'm' }, llm: fakeLlm({ checkpoint: checkpointText(), memory: null }), transcript: '用户：继续。' });
    assert.ok(second.backup);
    assert.ok(fs.existsSync(second.backup));
  } finally { jobs.dispose(); deps.store.close(); }
});

test('Dream consolidates from verified sessions and rejects truncated or invalid JSON', async () => {
  const root = tmp();
  const deps = tmpOf(root);
  const jobs = new MemoryJobs(deps);
  try {
    const r = await jobs.dream({ projectId: 'abc123abc123', cwd: process.cwd(), route: { provider: 'p', model: 'm' }, llm: fakeLlm({ memory: '# Project memory\n\n## Rules\n\n- 不要直接改生产。\n', summary: '提炼发布规则', changed: ['新增生产发布规则'] }), sessionQuery: fakeQuery() });
    assert.equal(r.ok, true);
    assert.equal(r.changed, true);
    assert.equal(r.sessions, 1);
    assert.ok(fs.existsSync(r.path));
    const preview = await jobs.dream({ projectId: 'abc123abc123', cwd: process.cwd(), route: { provider: 'p', model: 'm' }, llm: fakeLlm({ memory: '# Project memory\n\n## Rules\n\n- 新规则。\n', summary: 'x' }), sessionQuery: fakeQuery(), dryRun: true });
    assert.equal(preview.wrote, false);
    assert.match(fs.readFileSync(r.path, 'utf8'), /不要直接改生产/);
    const fail = await jobs.dream({ projectId: 'abc123abc123', cwd: process.cwd(), route: { provider: 'p', model: 'm' }, llm: fakeLlm('not json'), sessionQuery: fakeQuery() }).catch(e => e);
    assert.ok(fail instanceof Error);
  } finally { jobs.dispose(); deps.store.close(); }
});

test('Distill defaults to dry run; writing adds new SKILL.md only in the explicit mode', async () => {
  const root = tmp();
  const cwd = tmp();
  const deps = tmpOf(root);
  const jobs = new MemoryJobs(deps);
  const payload = { summary: '重复部署流程', shortlist: [{ workflow: '发布前检查', evidence: '两次会话', confidence: 'high', recommendation: 'create' }], assets: [{ name: 'release-check', description: '发布前检查清单', content: '---\nname: release-check\ndescription: 发布前检查清单\n---\n\n# Release check\n\n1. 运行测试。\n2. 检查变更。\n' }] };
  try {
    const dry = await jobs.distill({ projectId: 'abc123abc123', cwd, route: { provider: 'p', model: 'm' }, llm: fakeLlm(payload), sessionQuery: fakeQuery(), dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.written.length, 0);
    assert.ok(!fs.existsSync(path.join(cwd, '.dsh-mimo')));
    assert.ok(!fs.existsSync(path.join(cwd, '.dsh')));
    const write = await jobs.distill({ projectId: 'abc123abc123', cwd, route: { provider: 'p', model: 'm' }, llm: fakeLlm(payload), sessionQuery: fakeQuery(), dryRun: false });
    assert.equal(write.written.length, 1);
    assert.ok(fs.existsSync(write.written[0]));
    assert.equal(write.written[0], path.join(cwd, '.dsh', 'skills', 'release-check', 'SKILL.md'));
    assert.ok(fs.existsSync(write.reportPath));
    const again = await jobs.distill({ projectId: 'abc123abc123', cwd, route: { provider: 'p', model: 'm' }, llm: fakeLlm(payload), sessionQuery: fakeQuery(), dryRun: false });
    assert.equal(again.written.length, 0);
  } finally { jobs.dispose(); deps.store.close(); }
});

test('Dream sees read-only global memory and truncated ordinary tool results as evidence', async () => {
  const root = tmp();
  const deps = tmpOf(root);
  const jobs = new MemoryJobs(deps);
  const requests = [];
  const llm = {
    async *stream(request) {
      requests.push(request);
      yield { type: 'text-delta', text: JSON.stringify({ memory: '# Project memory\n\n## Rules\n\n- 全局偏好仅在跨项目时复用。\n', summary: 'checked' }) };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  try {
    deps.store.write({ scope: 'global', scopeId: '', key: 'MEMORY' }, '# Global memory\n\n## Rules\n\n- 用户偏好使用简体中文。\n');
    await jobs.dream({ projectId: 'abc123abc123', cwd: process.cwd(), route: { provider: 'p', model: 'm' }, llm, sessionQuery: fakeQuery() });
    assert.equal(requests.length, 1);
    const prompt = requests[0].messages[0].content[0].text;
    assert.match(prompt, /<global_memory_readonly>/);
    assert.match(prompt, /用户偏好使用简体中文/);
    assert.match(prompt, /tool result: deploy checklist verified/);
    assert.match(requests[0].system, /Global memory is read-only context/);
  } finally { jobs.dispose(); deps.store.close(); }
});

test('disableWrite blocks all automatic/manual memory writers but still permits read-only Dream preview', async () => {
  const root = tmp();
  const deps = tmpOf(root);
  deps.config.disableWrite = true;
  const jobs = new MemoryJobs(deps);
  try {
    await assert.rejects(jobs.checkpoint({ projectId: 'abc123abc123', sessionId: 'session-a', route: { provider: 'p', model: 'm' }, llm: fakeLlm({ checkpoint: checkpointText(), memory: null }), transcript: '用户：x' }), /disableWrite/);
    await assert.rejects(jobs.dream({ projectId: 'abc123abc123', cwd: process.cwd(), route: { provider: 'p', model: 'm' }, llm: fakeLlm({ memory: '# Project memory\n', summary: 'x' }), sessionQuery: fakeQuery() }), /disableWrite/);
    await assert.rejects(jobs.distill({ projectId: 'abc123abc123', cwd: process.cwd(), route: { provider: 'p', model: 'm' }, llm: fakeLlm({ summary: 'x', shortlist: [], assets: [] }), sessionQuery: fakeQuery(), dryRun: false }), /disableWrite/);
    const preview = await jobs.dream({ projectId: 'abc123abc123', cwd: process.cwd(), route: { provider: 'p', model: 'm' }, llm: fakeLlm({ memory: '# Project memory\n\n## Rules\n\n- preview only\n', summary: 'x' }), sessionQuery: fakeQuery(), dryRun: true });
    assert.equal(preview.dryRun, true);
    assert.equal(preview.wrote, false);
    assert.equal(deps.store.read({ scope: 'projects', scopeId: 'abc123abc123', key: 'MEMORY' }), undefined, 'preview must not seed a project memory file');
  } finally { jobs.dispose(); deps.store.close(); }
});

test('checkpoint thresholds follow MiMo density and clamp below the reserved window', () => {
  assert.deepEqual(resolveThresholds(null, 200000, 13000), [40000, 80000, 120000, 160000]);
  assert.equal(resolveThresholds(null, 20000, 13000).length, 0);
  assert.equal(resolveThresholds(null, 1000000).length, 18);
  assert.deepEqual(resolveThresholds(['10K', '250K', '300K'], 200000, 13000), [10000, 187000]);
  assert.deepEqual(resolveThresholds([], 200000), []);
});

test('streamCompletion turns finish errors, abort and truncation into failures', async () => {
  const base = { provider: 'p', model: 'm' };
  await assert.rejects(streamCompletion({ async *stream() { yield { type: 'finish', reason: { kind: 'error', failure: { message: 'no' } } }; } }, base, { user: 'x' }), /no/);
  await assert.rejects(streamCompletion({ async *stream() { yield { type: 'finish', reason: { kind: 'max-tokens' } }; } }, base, { user: 'x' }), /truncated/);
  await assert.rejects(streamCompletion({ async *stream() { yield { type: 'text-delta', text: 'hi' }; } }, base, { user: 'x' }), /did not finish/);
});

test('Dream and Distill schedule timestamps advance only after completed non-preview runs', async () => {
  const root = tmp();
  const cwd = tmp();
  const deps = tmpOf(root);
  const jobs = new MemoryJobs(deps);
  const projectId = 'abc123abc123';
  const emptyQuery = { ...fakeQuery(), async filterSessions() { return []; } };
  const route = { provider: 'p', model: 'm' };
  try {
    const skippedDream = await jobs.dream({ projectId, cwd, route, llm: fakeLlm({ memory: '' }), sessionQuery: emptyQuery });
    assert.match(skippedDream.skipped, /No readable project sessions/);
    assert.equal(deps.state.data.projects[projectId]?.lastDreamAt, undefined);
    const previewDream = await jobs.dream({ projectId, cwd, route, llm: fakeLlm({ memory: '' }), sessionQuery: fakeQuery(), dryRun: true });
    assert.equal(previewDream.dryRun, true);
    assert.equal(deps.state.data.projects[projectId]?.lastDreamAt, undefined);
    const completedDream = await jobs.dream({ projectId, cwd, route, llm: fakeLlm({ memory: '', summary: 'none' }), sessionQuery: fakeQuery() });
    assert.equal(completedDream.changed, false);
    assert.ok(deps.state.data.projects[projectId].lastDreamAt > 0);

    const skippedDistill = await jobs.distill({ projectId, cwd, route, llm: fakeLlm({ summary: 'none', shortlist: [], assets: [] }), sessionQuery: emptyQuery, dryRun: false });
    assert.match(skippedDistill.skipped, /No readable project sessions/);
    assert.equal(deps.state.data.projects[projectId]?.lastDistillAt, undefined);
    const previewDistill = await jobs.distill({ projectId, cwd, route, llm: fakeLlm({ summary: 'none', shortlist: [], assets: [] }), sessionQuery: fakeQuery(), dryRun: true });
    assert.equal(previewDistill.dryRun, true);
    assert.equal(deps.state.data.projects[projectId]?.lastDistillAt, undefined);
    const completedDistill = await jobs.distill({ projectId, cwd, route, llm: fakeLlm({ summary: 'none', shortlist: [], assets: [] }), sessionQuery: fakeQuery(), dryRun: false });
    assert.equal(completedDistill.dryRun, false);
    assert.ok(deps.state.data.projects[projectId].lastDistillAt > 0);
  } finally {
    jobs.dispose();
    deps.store.close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
