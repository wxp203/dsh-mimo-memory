import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.js';
import { projectIdFor } from '../lib/paths.js';
import { CHECKPOINT_SECTIONS } from '../lib/checkpoint-format.js';
import { MemoryStore } from '../lib/store.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-mimo-integration-'));
const checkpointText = ['# Session checkpoint', 'Topic: 集成测试', ...CHECKPOINT_SECTIONS.map((h, i) => `${h}\n\n${i === 0 ? '> 用户：测试记忆。' : '(none)'}`)].join('\n');

function fakeHost(initialPressure) {
  const services = {};
  const listeners = new Map();
  const tools = new Map();
  const commands = new Map();
  const agents = new Map();
  const effects = [];
  const pressure = { value: initialPressure };
  let llmCalls = 0;
  const llm = {
    async *stream(request) {
      llmCalls++;
      const text = request.system.includes('session checkpoints') ? JSON.stringify({ checkpoint: checkpointText, memory: '# Project memory\n\n## Rules\n\n- Tested rule.\n' })
        : request.system.includes('Distill') ? JSON.stringify({ summary: 'none', shortlist: [], assets: [] })
          : JSON.stringify({ memory: '', summary: 'none' });
      yield { type: 'text-delta', text };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
  services.llm = llm;
  services.tokenMeter = { contextPressure: () => pressure.value };
  services.agentDefaultModel = { currentSelection: () => ({ provider: 'p', model: 'm' }) };
  services.agents = { get: id => agents.get(id) };
  services.commands = { register(def) { commands.set(def.name, def); return () => commands.delete(def.name); } };
  services.sessionQuery = {
    async filterSessions() { return [{ header: { id: 'session-x', cwd: process.cwd(), createdAt: Date.now() } }]; },
    async readTitleSnapshots() { return []; },
    async readSession() { return { inheritedEventCount: 0, events: [
      { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '请记住项目规则：测试先于发布。每次发布前都要运行完整测试，并在结果中说明验证范围。' }] } },
      { seq: 2, type: 'assistant/message', data: { message: { source: { kind: 'model' }, content: [{ type: 'text', text: '已记录：项目要求测试先于发布，发布前运行完整测试并说明验证范围。' }] } } },
    ] }; },
  };
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    get: name => services[name],
    tools: { register(def) { tools.set(def.name, def); return () => tools.delete(def.name); } },
    on(event, fn) { if (!listeners.has(event)) listeners.set(event, []); listeners.get(event).push(fn); return () => {}; },
    effect(fn) { const d = fn(); if (typeof d === 'function') effects.push(d); },
    inject(names, fn) { fn({ get: name => services[name] }); },
  };
  return {
    ctx, services, listeners, tools, commands, effects, pressure,
    registerAgent(agent) { agents.set(agent.session.header.id, agent); },
    get llmCalls() { return llmCalls; },
    async emit(event, ...args) { for (const fn of listeners.get(event) ?? []) await fn(...args); },
    dispose() { for (const d of effects.reverse()) d(); },
  };
}

function fakeAgent() {
  const messages = [];
  const events = [];
  let seq = 0;
  const session = {
    header: { id: 'session-x', cwd: process.cwd(), createdAt: Date.now(), origin: undefined, delegationDepth: 0 },
    ownEvents: () => events,
    deriveMessages: () => messages,
    append(type, data, opts) {
      if (type === 'user/message') {
        messages.push(data);
        events.push({ seq: ++seq, type, data });
      }
    },
  };
  const agent = {
    session, model: { current: () => ({ provider: 'p', model: 'm' }) }, options: { provider: 'p', model: 'm' },
    async runMaintenance(task) { return task(new AbortController().signal); },
  };
  const addUser = text => { const msg = { id: `u${++seq}`, role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }; messages.push(msg); events.push({ seq, type: 'user/message', data: msg }); };
  const addAssistant = text => { events.push({ seq: ++seq, type: 'assistant/message', data: { message: { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text }] } } }); };
  return { agent, session, events, messages, addUser, addAssistant };
}

async function setup(pressure, overrides = {}, rawFactory) {
  const root = tmp();
  const host = fakeHost(pressure);
  const workspace = tmp();
  const fake = fakeAgent();
  fake.session.header.cwd = workspace;
  apply(host.ctx, rawFactory
    ? rawFactory(root, workspace)
    : { root, checkpoint: { enabled: true, thresholds: null, timeoutMs: 5000 }, dream: { auto: false }, distill: { auto: false }, ...overrides });
  host.registerAgent(fake.agent);
  await host.emit('agent/created', { agent: fake.agent });
  return { root, host, workspace, fake };
}

test('apply registers DSH tools, commands, seeds an isolated memory tree and injects a snapshot only when changed', async () => {
  const { root, host, workspace, fake } = await setup({ pressureTokens: 0, contextWindow: 200000 });
  try {
    assert.deepEqual([...host.tools.keys()].sort(), ['memory', 'mimo_memory_checkpoint', 'mimo_memory_distill', 'mimo_memory_dream']);
    assert.deepEqual([...host.commands.keys()].sort(), ['distill', 'dream', 'mimo-memory']);
    const pid = projectIdFor(workspace);
    const pfile = path.join(root, 'projects', pid, 'MEMORY.md');
    assert.ok(fs.existsSync(pfile), 'project memory template is bootstrapped');
    const tool = host.tools.get('memory');
    const exec = { agent: fake.agent, signal: new AbortController().signal };
    let out = await tool.execute({ operation: 'write', scope: 'projects', key: 'MEMORY', content: '# Project memory\n\n## Rules\n\n- 必须先运行单元测试再发布。\n' }, exec);
    assert.equal(out.written, 'updated');
    out = await tool.execute({ operation: 'search', query: '单元测试' }, exec);
    assert.equal(out.results.length, 1);
    assert.match(out.results[0].snippet, /单元测试/);
    assert.match(out.render, /单元测试/);
    const cmdOut = await host.commands.get('mimo-memory').handler({ agent: fake.agent, rawInput: 'remember --global 回答保持简洁', signal: new AbortController().signal, commandId: 'c1' });
    assert.equal(cmdOut.kind, 'success');
    assert.match(fs.readFileSync(path.join(root, 'global', 'MEMORY.md'), 'utf8'), /回答保持简洁/);
    const statusOut = await host.commands.get('mimo-memory').handler({ agent: fake.agent, rawInput: 'status', signal: new AbortController().signal, commandId: 'c2' });
    assert.match(statusOut.text, /独立记忆库/);
    const decision = await host.listeners.get('agent/pre-step')[0]({ agent: fake.agent, step: 1, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [fake.messages[0] || { role: 'user', content: [] }] }));
    assert.equal(decision.messages[0].source.kind, 'mimo-memory');
    assert.match(decision.messages[0].content[0].text, /必须先运行单元测试再发布/);
    // DSH persists the accepted decision; simulate that before the identical next step.
    fake.messages.unshift(decision.messages[0]);
    const again = await host.listeners.get('agent/pre-step')[0]({ agent: fake.agent, step: 2, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [fake.messages[1]] }));
    assert.deepEqual(again.messages, [fake.messages[1]], 'an unchanged snapshot already visible in the session must not be injected twice');
  } finally { host.dispose(); fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(workspace, { recursive: true, force: true }); }
});

test('manual checkpoint tool writes validated checkpoint and advances the watermark', async () => {
  const { root, host, workspace, fake } = await setup({ pressureTokens: 0, contextWindow: 200000 });
  try {
    fake.addUser('请记住：测试先于发布。');
    fake.addAssistant('好的，我会记录测试先于发布的规则。');
    const out = await host.tools.get('mimo_memory_checkpoint').execute({}, { agent: fake.agent, signal: new AbortController().signal });
    assert.equal(out.ok, true);
    assert.ok(fs.existsSync(out.checkpointPath));
    assert.match(fs.readFileSync(out.checkpointPath, 'utf8'), /## §11 Open notes/);
    const none = await host.tools.get('mimo_memory_checkpoint').execute({}, { agent: fake.agent, signal: new AbortController().signal }).catch(e => e);
    assert.ok(none instanceof Error);
    assert.match(none.message, /没有尚未写入检查点的新对话/);
  } finally { host.dispose(); fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(workspace, { recursive: true, force: true }); }
});

test('automatic threshold checkpoint runs once for newly crossed thresholds and records state', async () => {
  const { root, host, workspace, fake } = await setup({ pressureTokens: 50000, contextWindow: 200000 });
  try {
    fake.addUser('请描述项目规则。');
    fake.addAssistant('项目规则是测试先于发布。');
    await host.emit('agent/status', { agent: fake.agent, status: 'idle' });
    await new Promise(resolve => setTimeout(resolve, 150));
    const cp = path.join(root, 'sessions', 'session-x', 'checkpoint.md');
    assert.match(fs.readFileSync(cp, 'utf8'), /Topic: 集成测试/);
    const state = JSON.parse(fs.readFileSync(path.join(root, 'state', 'jobs.json'), 'utf8'));
    assert.deepEqual(state.sessions['session-x'].fired, [40000]);
    assert.ok(host.llmCalls >= 1);
    const calls = host.llmCalls;
    await host.emit('agent/status', { agent: fake.agent, status: 'idle' });
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(host.llmCalls, calls, 'already fired thresholds must not call the model again');
  } finally { host.dispose(); fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(workspace, { recursive: true, force: true }); }
});

test('failed automatic checkpoint does not corrupt old checkpoint or advance watermark', async () => {
  const { root, host, workspace, fake } = await setup({ pressureTokens: 50000, contextWindow: 200000 });
  try {
    fake.addUser('请描述项目规则。');
    fake.addAssistant('项目规则是测试先于发布。');
    host.services.llm = { async *stream() { yield { type: 'text-delta', text: 'not json' }; yield { type: 'finish', reason: { kind: 'stop' } }; } };
    await host.emit('agent/status', { agent: fake.agent, status: 'idle' });
    await new Promise(resolve => setTimeout(resolve, 150));
    const state = JSON.parse(fs.readFileSync(path.join(root, 'state', 'jobs.json'), 'utf8'));
    assert.deepEqual(state.sessions['session-x'].fired, []);
    assert.equal(state.sessions['session-x'].checkpointSeq, 0);
    assert.match(state.sessions['session-x'].lastError, /valid JSON|JSON/);
  } finally { host.dispose(); fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(workspace, { recursive: true, force: true }); }
});

test('memory write authority separates main-session memory from task-bound subagent progress', async () => {
  const { root, host, workspace, fake } = await setup({ pressureTokens: 0, contextWindow: 200000 });
  try {
    const tool = host.tools.get('memory');
    const mainExec = { agent: fake.agent, signal: new AbortController().signal };
    await assert.rejects(tool.execute({ operation: 'write', scope: 'sessions', key: 'tasks/T1/progress', content: 'main should not write' }, mainExec), /保留给子代理/);
    const sub = fakeAgent();
    sub.session.header.id = 'session-sub';
    sub.session.header.cwd = workspace;
    sub.session.header.origin = 'subagent';
    sub.session.header.delegationDepth = 1;
    const subExec = { agent: sub.agent, signal: new AbortController().signal };
    await assert.rejects(tool.execute({ operation: 'write', scope: 'projects', key: 'MEMORY', content: 'hack' }, subExec), /子代理只能/);
    await assert.rejects(tool.execute({ operation: 'delete', scope: 'projects', key: 'MEMORY' }, subExec), /子代理只能/);
    const ok = await tool.execute({ operation: 'write', scope: 'sessions', scopeId: 'session-sub', key: 'tasks/T1/progress', content: '子任务完成一半' }, subExec);
    assert.equal(ok.written, 'created');
    assert.ok(fs.existsSync(path.join(root, 'sessions', 'session-sub', 'tasks', 'T1', 'progress.md')));
    await assert.rejects(tool.execute({ operation: 'write', scope: 'sessions', scopeId: 'session-x', key: 'tasks/T1/progress', content: 'cross-task' }, subExec), /子代理只能/);
    // Reads remain available to subagents.
    const read = await tool.execute({ operation: 'read', scope: 'projects', key: 'MEMORY' }, subExec);
    assert.match(read.content, /Project memory/);
  } finally { host.dispose(); fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(workspace, { recursive: true, force: true }); }
});

test('disableWrite blocks memory mutations and auto jobs while keeping reads and existing snapshots available', async () => {
  const { root, host, workspace, fake } = await setup({ pressureTokens: 50000, contextWindow: 200000 }, { disableWrite: true });
  try {
    const pid = projectIdFor(workspace);
    const file = path.join(root, 'projects', pid, 'MEMORY.md');
    assert.ok(!fs.existsSync(file), 'disableWrite must also suppress template seeding');
    const helper = new MemoryStore(root);
    try {
      const loc = { scope: 'projects', scopeId: pid, key: 'MEMORY' };
      helper.write(loc, '# Project memory\n\n## Rules\n\n- 旧规则。\n');
      helper.write(loc, '# Project memory\n\n## Rules\n\n- 停写后已有内容只读可见。\n', { backup: true });
    } finally { helper.close(); }
    const tool = host.tools.get('memory');
    const exec = { agent: fake.agent, signal: new AbortController().signal };
    const found = await tool.execute({ operation: 'search', query: '停写' }, exec);
    assert.equal(found.results.length, 1);
    const history = await tool.execute({ operation: 'history', scope: 'projects', key: 'MEMORY' }, exec);
    assert.equal(history.total, 1);
    await assert.rejects(tool.execute({ operation: 'write', scope: 'projects', key: 'MEMORY', content: 'new' }, exec), /disableWrite/);
    await assert.rejects(tool.execute({ operation: 'delete', scope: 'projects', key: 'MEMORY' }, exec), /disableWrite/);
    await assert.rejects(tool.execute({ operation: 'restore', backup: history.backups[0].id }, exec), /disableWrite/);
    await assert.rejects(host.tools.get('mimo_memory_checkpoint').execute({}, exec), /disableWrite/);
    fake.addUser('这轮应该被禁止自动写检查点。');
    fake.addAssistant('好的。');
    await host.emit('agent/status', { agent: fake.agent, status: 'idle' });
    await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(!fs.existsSync(path.join(root, 'sessions', 'session-x', 'checkpoint.md')));
    const status = await host.commands.get('mimo-memory').handler({ agent: fake.agent, rawInput: 'status', signal: new AbortController().signal, commandId: 'c-disabled' });
    assert.match(status.text, /写入状态：已停用/);
  } finally { host.dispose(); fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(workspace, { recursive: true, force: true }); }
});

test('assistant/message triggers a checkpoint mid-turn without waiting for agent status idle', async () => {
  const { root, host, workspace, fake } = await setup({ pressureTokens: 50000, contextWindow: 200000 });
  try {
    fake.addUser('继续实现检查点。');
    fake.addAssistant('已实现，下一步测试。');
    await host.emit('session/event', fake.session, { type: 'assistant/message', seq: 3, data: {} });
    await new Promise(resolve => setTimeout(resolve, 220));
    const cp = path.join(root, 'sessions', 'session-x', 'checkpoint.md');
    assert.match(fs.readFileSync(cp, 'utf8'), /Topic: 集成测试/);
    const state = JSON.parse(fs.readFileSync(path.join(root, 'state', 'jobs.json'), 'utf8'));
    assert.deepEqual(state.sessions['session-x'].fired, [40000]);
    assert.ok(host.llmCalls >= 1);
  } finally { host.dispose(); fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(workspace, { recursive: true, force: true }); }
});

test('pre-step snapshot includes current-session task progress alongside memory', async () => {
  const { root, host, workspace, fake } = await setup({ pressureTokens: 0, contextWindow: 200000 });
  try {
    const taskFile = path.join(root, 'sessions', 'session-x', 'tasks', 'T2', 'progress.md');
    fs.mkdirSync(path.dirname(taskFile), { recursive: true });
    fs.writeFileSync(taskFile, '# T2 progress\n\n- 已完成后端接口，正在补充回归测试。\n', 'utf8');
    fake.addUser('继续。');
    const decision = await host.listeners.get('agent/pre-step')[0]({ agent: fake.agent, step: 1, signal: new AbortController().signal }, async () => ({ kind: 'enter', messages: [fake.messages.at(-1)] }));
    const text = decision.messages[0].content[0].text;
    assert.match(text, /## 本会话任务进度/);
    assert.match(text, /tasks\/T2\/progress\.md/);
    assert.match(text, /已完成后端接口/);
  } finally { host.dispose(); fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(workspace, { recursive: true, force: true }); }
});

test('memory tool lists memories, reads by query and restores tracked backups with write authority', async () => {
  const { root, host, workspace, fake } = await setup({ pressureTokens: 0, contextWindow: 200000 });
  try {
    const tool = host.tools.get('memory');
    const exec = { agent: fake.agent, signal: new AbortController().signal };
    await tool.execute({ operation: 'write', scope: 'projects', key: 'MEMORY', content: '# Project memory\n\n## Rules\n\n- 第一版规则：发布先测试。\n' }, exec);
    await new Promise(resolve => setTimeout(resolve, 5));
    await tool.execute({ operation: 'write', scope: 'projects', key: 'MEMORY', content: '# Project memory\n\n## Rules\n\n- 第二版规则：发布先测试再通知。\n' }, exec);
    const listed = await tool.execute({ operation: 'list', scope: 'projects', type: 'memory' }, exec);
    assert.equal(listed.total, 1);
    assert.match(listed.entries[0].preview, /第二版规则/);
    assert.match(listed.render, /MEMORY/);
    const history = await tool.execute({ operation: 'history', scope: 'projects', key: 'MEMORY' }, exec);
    assert.equal(history.total, 2);
    assert.equal(history.backups[0].kind, 'memory');
    const byQuery = await tool.execute({ operation: 'read', query: '第二版规则' }, exec);
    assert.match(byQuery.content, /第二版规则/);

    const sub = fakeAgent();
    sub.session.header.id = 'session-sub';
    sub.session.header.cwd = workspace;
    sub.session.header.origin = 'subagent';
    sub.session.header.delegationDepth = 1;
    await assert.rejects(tool.execute({ operation: 'restore', backup: history.backups[0].id }, { agent: sub.agent, signal: new AbortController().signal }), /子代理只能/);

    const restored = await tool.execute({ operation: 'restore', backup: history.backups[0].id }, exec);
    assert.equal(restored.restored, true);
    assert.match(restored.render, /已从备份恢复/);
    const pid = projectIdFor(workspace);
    const file = path.join(root, 'projects', pid, 'MEMORY.md');
    assert.match(fs.readFileSync(file, 'utf8'), /第一版规则/);
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /第二版规则/);
    const after = await tool.execute({ operation: 'history', scope: 'projects', key: 'MEMORY' }, exec);
    assert.equal(after.total, 3);
    assert.equal(after.backups[0].kind, 'restore');
    assert.match(after.backups[0].id, /^backups\/restore\//);
  } finally { host.dispose(); fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(workspace, { recursive: true, force: true }); }
});

test('reconcileOnSearch=false keeps search on the index until an explicit status reconcile', async () => {
  const { root, host, workspace, fake } = await setup({ pressureTokens: 0, contextWindow: 200000 }, { reconcileOnSearch: false });
  try {
    const pid = projectIdFor(workspace);
    const file = path.join(root, 'projects', pid, 'MEMORY.md');
    fs.writeFileSync(file, '# Project memory\n\n## Rules\n\n- 独特词NotIndexedYet 只存在于磁盘。\n', 'utf8');
    const tool = host.tools.get('memory');
    const exec = { agent: fake.agent, signal: new AbortController().signal };
    const before = await tool.execute({ operation: 'search', query: 'NotIndexedYet' }, exec);
    assert.equal(before.results.length, 0);
    await host.commands.get('mimo-memory').handler({ agent: fake.agent, rawInput: 'status', signal: new AbortController().signal, commandId: 'c-reconcile' });
    const after = await tool.execute({ operation: 'search', query: 'NotIndexedYet' }, exec);
    assert.equal(after.results.length, 1);
  } finally { host.dispose(); fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(workspace, { recursive: true, force: true }); }
});

test('Dream and Distill commands advance automatic timestamps only for real non-preview runs', async () => {
  const { root, host, workspace, fake } = await setup({ pressureTokens: 0, contextWindow: 200000 });
  try {
    const pid = projectIdFor(workspace);
    const stateFile = path.join(root, 'state', 'jobs.json');
    const readState = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    const signal = new AbortController().signal;
    const dreamPreview = await host.commands.get('dream').handler({ agent: fake.agent, rawInput: '--dry-run', signal, commandId: 'c-dream-preview' });
    assert.equal(dreamPreview.kind, 'success');
    assert.equal(readState().projects?.[pid]?.lastDreamAt, undefined);
    const distillPreview = await host.commands.get('distill').handler({ agent: fake.agent, rawInput: '--dry-run', signal, commandId: 'c-distill-preview' });
    assert.equal(distillPreview.kind, 'success');
    assert.equal(readState().projects?.[pid]?.lastDistillAt, undefined);

    const dream = await host.commands.get('dream').handler({ agent: fake.agent, rawInput: '', signal, commandId: 'c-dream' });
    assert.equal(dream.kind, 'success');
    assert.ok(readState().projects?.[pid]?.lastDreamAt > 0, dream.text);
    const distill = await host.commands.get('distill').handler({ agent: fake.agent, rawInput: '', signal, commandId: 'c-distill' });
    assert.equal(distill.kind, 'success');
    assert.ok(readState().projects?.[pid]?.lastDistillAt > 0, distill.text);
  } finally { host.dispose(); fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(workspace, { recursive: true, force: true }); }
});

test('volatile settings update checkpoint and write behavior live without remounting the plugin', async () => {
  const live = {
    disableWrite: false,
    snapshotTokenBudget: 10000,
    reconcileOnSearch: true,
    checkpointEnabled: false,
    dreamAuto: false,
    dreamIntervalDays: 7,
    dreamWindowDays: 7,
    dreamMaxSessions: 8,
    distillAuto: false,
    distillIntervalDays: 30,
    distillWindowDays: 30,
    distillMaxSessions: 12,
  };
  const ref = key => ({ get: () => live[key] });
  const { root, host, workspace, fake } = await setup({ pressureTokens: 50000, contextWindow: 200000 }, {}, root => ({
    root,
    disableWrite: ref('disableWrite'),
    snapshotTokenBudget: ref('snapshotTokenBudget'),
    reconcileOnSearch: ref('reconcileOnSearch'),
    checkpoint: { enabled: ref('checkpointEnabled') },
    dream: {
      auto: ref('dreamAuto'), intervalDays: ref('dreamIntervalDays'),
      windowDays: ref('dreamWindowDays'), maxSessions: ref('dreamMaxSessions'),
    },
    distill: {
      auto: ref('distillAuto'), intervalDays: ref('distillIntervalDays'),
      windowDays: ref('distillWindowDays'), maxSessions: ref('distillMaxSessions'),
    },
  }));
  try {
    const runtimeFile = path.join(root, 'state', 'runtime.json');
    const initialRuntime = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
    assert.ok(initialRuntime.instanceId);
    assert.equal(initialRuntime.configUpdatedAt, null);
    const cp = path.join(root, 'sessions', 'session-x', 'checkpoint.md');
    fake.addUser('请整理当前会话为检查点。');
    fake.addAssistant('好的，我会保留尚未写入的进展。');
    await host.emit('agent/status', { agent: fake.agent, status: 'idle' });
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.doesNotMatch(fs.readFileSync(cp, 'utf8'), /^Topic:/m, 'checkpoint auto saving is off in the live reference');

    live.checkpointEnabled = true;
    await host.emit('loader/volatile-update');
    const updatedRuntime = JSON.parse(fs.readFileSync(runtimeFile, 'utf8'));
    assert.equal(updatedRuntime.instanceId, initialRuntime.instanceId, 'volatile update must not remount the plugin');
    assert.ok(updatedRuntime.configUpdatedAt);
    await host.emit('agent/status', { agent: fake.agent, status: 'idle' });
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.match(fs.readFileSync(cp, 'utf8'), /^Topic: 集成测试/m, 'volatile update enables checkpoint scheduling');

    const tool = host.tools.get('memory');
    const exec = { agent: fake.agent, signal: new AbortController().signal };
    await tool.execute({ operation: 'write', scope: 'global', key: 'MEMORY', content: '# Global\n\n- 可在界面临时开启停写。\n' }, exec);
    live.disableWrite = true;
    await host.emit('loader/volatile-update');
    await assert.rejects(tool.execute({ operation: 'write', scope: 'global', key: 'MEMORY', content: 'blocked\n' }, exec), /disableWrite/);
    const read = await tool.execute({ operation: 'read', scope: 'global', key: 'MEMORY' }, exec);
    assert.match(read.content, /可在界面临时开启停写/);
  } finally { host.dispose(); fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(workspace, { recursive: true, force: true }); }
});
