import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { resolveConfig, resolveThresholds } from './lib/config.js';
import { MemoryStore } from './lib/store.js';
import { StateStore } from './lib/state.js';
import { MemoryJobs, seedProjectMemory } from './lib/jobs.js';
import { SnapshotCache, lastSnapshotText } from './lib/snapshot.js';
import { createMemoryTool } from './lib/tools.js';
import { projectIdFor, safeId } from './lib/paths.js';
import { transcriptFromEvents, seedCheckpointAt } from './lib/capture.js';
import { CHECKPOINT_TEMPLATE } from './lib/checkpoint-format.js';
import { Config } from './lib/schema.js';

const CHECKPOINT = Symbol('mimo-memory-checkpoint');
const JOB_TOOL_TIMEOUT = 300_000;

export { Config };

function service(ctx, name) {
  try { return ctx.get?.(name) ?? ctx[name]; } catch { return undefined; }
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function snapshotMessage(text) {
  return deepFreeze({
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'mimo-memory', form: 'snapshot', sections: [{ name: 'mimo-memory', text }] },
  });
}

function routeFromAgent(agent) {
  const session = agent?.session;
  let selected;
  let header;
  try { selected = agent?.model?.current?.(); } catch {}
  try { header = session?.requestHeader?.()?.config; } catch {}
  const provider = selected?.provider ?? header?.provider ?? agent?.options?.provider;
  const model = selected?.model ?? header?.model ?? agent?.options?.model;
  return { provider, model, sessionId: `mimo-memory-${session?.header?.id ?? 'aux'}` };
}

function routeDefault(ctx, suffix) {
  let selected;
  try { selected = service(ctx, 'agentDefaultModel')?.currentSelection?.(); } catch {}
  return { provider: selected?.provider, model: selected?.model, sessionId: `mimo-memory-${suffix ?? randomUUID()}` };
}

function formatResults(value) {
  const lines = [`共检索到 ${value.total ?? value.results?.length ?? 0} 条（BM25 排序；命中数不是语义置信度）。`];
  if (!value.results?.length) lines.push('没有匹配。换更独特的词重试：项目名、函数名、flag 或 ID；也可直接查看记忆目录。');
  for (const r of value.results ?? []) {
    lines.push('', `### ${r.path ?? `${r.scope}/${r.scopeId || ''}/${r.type}`}`, `作用域：${r.scope}${r.scopeId ? `/${r.scopeId}` : ''}；类型：${r.type}；得分：${Number(r.score).toFixed(3)}`, r.snippet || r.body || '');
  }
  return lines.join('\n');
}

function formatJobResult(kind, value) {
  if (!value) return `${kind}: 没有返回结果。`;
  if (value.skipped) return `${kind}: 已跳过 —— ${value.skipped}`;
  if (kind === 'checkpoint') return `已更新会话检查点：${value.checkpointPath}${value.memoryPath ? `\n已更新项目记忆：${value.memoryPath}` : ''}${value.backup ? `\n旧检查点备份：${value.backup}` : ''}`;
  if (kind === 'dream') {
    const head = value.dryRun ? 'Dream 预演完成，未写入。' : value.changed ? 'Dream 完成，已更新项目记忆。' : 'Dream 完成：没有需要修改的项目记忆。';
    return [head, value.summary ? `摘要：${value.summary}` : '', value.changes?.length ? `改动：\n${value.changes.map(x => `- ${x}`).join('\n')}` : '', value.path ? `文件：${value.path}` : '', value.backup ? `备份：${value.backup}` : '', value.preview ? `\n预览（前 10000 字符）：\n${value.preview}` : ''].filter(Boolean).join('\n');
  }
  if (kind === 'distill') {
    const lines = [value.dryRun ? 'Distill 预演完成，未写入。' : 'Distill 完成。', value.summary ? `摘要：${value.summary}` : ''];
    if (value.shortlist?.length) lines.push('候选：', ...value.shortlist.map(c => `- ${c.workflow}（${c.confidence || '未知置信度'} / ${c.recommendation || '未建议'}）${c.evidence ? `：${c.evidence}` : ''}`));
    else lines.push('没有足够强的候选；未凑数。');
    if (value.assets?.length) lines.push('拟生成资产：', ...value.assets.map(a => `- ${a.name}: ${a.description}`));
    if (value.written?.length) lines.push('已写入技能文件：', ...value.written.map(p => `- ${p}`));
    if (value.reportPath) lines.push(`报告：${value.reportPath}`);
    return lines.filter(Boolean).join('\n');
  }
  return `${kind}: ${JSON.stringify(value)}`;
}

function makeTool(name, description, params, execute) {
  return {
    name, description,
    parameters: { type: 'object', properties: params },
    output: {
      schema: {},
      render(_args, value) { return [{ type: 'text', text: value?.render || JSON.stringify(value, null, 2) }]; },
    },
    execute: async (args, exec) => {
      const value = await execute(args ?? {}, exec);
      const canonical = JSON.parse(JSON.stringify(value ?? {}));
      if (typeof canonical.render !== 'string') canonical.render = formatJobResult(name.replace('mimo_memory_', ''), canonical);
      return canonical;
    },
  };
}

function appendMemoryText(current, text) {
  const heading = '## Discovered durable knowledge';
  const body = current || `# Project memory\n\n## Project context\n\n(none yet)\n\n## Rules\n\n(none yet)\n\n## Architecture decisions\n\n(none yet)\n\n## Discovered durable knowledge\n\n(none yet)\n`;
  const entry = `- ${text.trim().replace(/\r?\n/g, ' ')}`;
  const headingAt = body.indexOf(heading);
  if (headingAt < 0) return `${body.trimEnd()}\n\n${heading}\n\n${entry}\n`;
  const after = body.slice(headingAt + heading.length);
  const nextHeading = after.search(/\n## /);
  const sectionEnd = nextHeading >= 0 ? headingAt + heading.length + nextHeading : body.length;
  const before = body.slice(0, sectionEnd).replace(/\s+$/, '');
  const rest = body.slice(sectionEnd);
  return `${before}\n\n${entry}\n${rest}`;
}

function parsePositiveInt(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function renderStats(rows) {
  const out = [];
  for (const row of rows) out.push(`- ${row.scope}${row.scopeId ? `/${row.scopeId}` : ''} · ${row.type}: ${row.count} 条（${row.chars} 字符）`);
  return out.length ? out.join('\n') : '- 记忆库目前为空。';
}

export const name = 'mimo-memory';
// Cordis only exposes a service on the plugin context when it is declared here.
// Optional services (llm, commands, tokenMeter, sessionQuery, workingDirectory) are
// looked up per call, so profiles without them can still load the memory tools.
export const inject = ['tools'];

export function apply(ctx, rawConfig = {}) {
  let config = resolveConfig(rawConfig);
  const instanceId = randomUUID();
  const loadedAt = new Date().toISOString();
  let configUpdatedAt = null;
  const root = config.root;
  const logger = ctx.logger ?? console;
  const store = new MemoryStore(root);
  const state = new StateStore(root);
  const jobs = new MemoryJobs({ config, root, store, state, logger, now: () => Date.now() });
  const snapshots = new SnapshotCache(store, { caps: config.snapshotCaps, taskFiles: config.snapshotTaskFiles });
  const timers = new Set();
  const checkTimers = new Map();
  const runningAuto = new Set();
  const autoQueued = new Set();
  const failureUntil = new Map();
  const seeded = new Set();
  let disposed = false;

  const infoOf = agent => {
    const session = agent?.session;
    const sessionId = session?.header?.id;
    let cwd;
    try { cwd = service(ctx, 'workingDirectory')?.get?.(session); } catch {}
    if (!cwd) cwd = session?.header?.cwd;
    if (!cwd) cwd = process.cwd();
    const header = session?.header;
    const isSubagent = header?.origin === 'subagent' || header?.delegationDepth > 0;
    let projectId;
    try { projectId = projectIdFor(cwd); } catch {}
    return { session, sessionId, cwd, projectId, isSubagent };
  };

  // DSH keeps its own permission/sandbox layer. This plugin adds the
  // MiMo-style memory-tree boundary so a widened generic tool grant cannot
  // silently let a subagent rewrite shared project/global memory.
  const authorizeWrite = (agent, locator, action = 'write') => {
    if (config.disableWrite) {
      throw new Error('记忆写入已停用（disableWrite=true）；search/read 仍可用，本次未修改任何记忆文件。');
    }
    const info = infoOf(agent);
    const key = String(locator.key || '');
    const isTasksKey = key.split('/')[0].toLowerCase() === 'tasks';
    if (info.isSubagent) {
      const ownTaskFile = locator.scope === 'sessions'
        && locator.scopeId === info.sessionId
        && /^tasks\/[^/]+\/[\s\S]+$/.test(key);
      if (!ownTaskFile) {
        throw new Error('子代理只能通过 memory 工具写自己会话的 tasks/<taskId>/*；项目/全局记忆、笔记、检查点与其他会话均为只读。');
      }
      return;
    }
    if (locator.scope === 'sessions' && isTasksKey) {
      throw new Error('sessions/<id>/tasks/* 保留给子代理的任务进度；主会话请写 notes、checkpoint 或项目/全局记忆。');
    }
  };

  const ensureSeeded = agent => {
    const info = infoOf(agent);
    if (config.disableWrite) return;
    if (info.isSubagent || !info.sessionId || !info.projectId || seeded.has(info.sessionId)) return;
    seeded.add(info.sessionId);
    try {
      seedProjectMemory(store, info.projectId);
      seedCheckpointAt(root, info.sessionId, info.projectId);
      state.session(info.sessionId).projectId = info.projectId;
      state.session(info.sessionId).cwd = info.cwd;
      state.save();
    } catch (error) { logger.warn?.(`[mimo-memory] bootstrap failed: ${error?.message || error}`); }
  };

  const transcriptFor = (session, fromSeq) => {
    let events;
    try { events = session?.ownEvents?.() ?? session?.snapshotEvents?.() ?? session?.events ?? []; } catch { events = []; }
    const text = transcriptFromEvents(events, {
      fromSeq,
      perEventChars: config.checkpoint.perEventChars,
      maxChars: config.checkpoint.maxInputChars,
    });
    const seqs = events.map(e => Number(e.seq)).filter(Number.isFinite);
    return { text, endSeq: seqs.length ? Math.max(...seqs) : 0, events: events.length };
  };

  const remember = async (agent, text, global = false) => {
    const info = infoOf(agent);
    const loc = global ? { scope: 'global', scopeId: '', key: 'MEMORY' } : { scope: 'projects', scopeId: info.projectId, key: 'MEMORY' };
    authorizeWrite(agent, loc);
    const before = store.read(loc) ?? '';
    const next = appendMemoryText(before, text);
    if (next === before) return { unchanged: true };
    const written = store.write(loc, next, { backup: Boolean(before) });
    snapshots.invalidate();
    return { path: written.path, backup: written.backup || null };
  };

  const manualCheckpoint = async (agent, signal) => {
    const info = infoOf(agent);
    if (info.isSubagent) throw new Error('子代理不能触发会话检查点；请把发现写入任务进度或由主会话触发。');
    if (config.disableWrite) throw new Error('记忆写入已停用（disableWrite=true），未生成检查点；search/read 仍可用。');
    ensureSeeded(agent);
    const ss = state.session(info.sessionId);
    const { text, endSeq } = transcriptFor(info.session, (ss.checkpointSeq ?? 0) + 1);
    if (!text.trim()) throw new Error('当前会话没有尚未写入检查点的新对话内容。');
    const notes = store.read({ scope: 'sessions', scopeId: info.sessionId, key: 'notes' }) ?? '';
    const result = await jobs.checkpoint({ projectId: info.projectId, sessionId: info.sessionId, route: routeFromAgent(agent), llm: service(ctx, 'llm'), transcript: text, notes, signal });
    ss.checkpointSeq = Math.max(ss.checkpointSeq ?? 0, endSeq);
    ss.projectId = info.projectId;
    ss.cwd = info.cwd;
    ss.lastError = null;
    state.save();
    snapshots.invalidate();
    return result;
  };

  const checkAutoCheckpoint = agent => {
    if (disposed || !config.checkpoint.enabled || config.disableWrite) return;
    let info;
    try { info = infoOf(agent); } catch { return; }
    if (info.isSubagent || !info.sessionId || runningAuto.has(info.sessionId)) return;
    const meter = service(ctx, 'tokenMeter');
    if (!meter?.contextPressure) return;
    let pressure;
    try { pressure = meter.contextPressure(info.session); } catch { return; }
    const tokens = Number(pressure?.pressureTokens);
    const windowTokens = Number(pressure?.contextWindow);
    if (!(tokens > 0) || !(windowTokens > 0)) return;
    const thresholds = resolveThresholds(config.checkpoint.thresholds, windowTokens, config.checkpoint.reservedTokens);
    if (!thresholds.length) return;
    const ss = state.session(info.sessionId);
    const ladder = thresholds.join(',');
    if (ss.window !== windowTokens || ss.ladder !== ladder) { ss.window = windowTokens; ss.ladder = ladder; ss.fired = []; }
    const fired = new Set(Array.isArray(ss.fired) ? ss.fired : []);
    const crossed = thresholds.filter(t => tokens >= t && !fired.has(t));
    if (!crossed.length) return;
    if ((failureUntil.get(info.sessionId) ?? 0) > Date.now()) return;
    const { text, endSeq } = transcriptFor(info.session, (ss.checkpointSeq ?? 0) + 1);
    if (!text.trim()) {
      ss.fired = [...new Set([...fired, ...crossed])];
      state.save();
      return;
    }
    runningAuto.add(info.sessionId);
    const timer = setTimeout(async () => {
      timers.delete(timer);
      try {
        const notes = store.read({ scope: 'sessions', scopeId: info.sessionId, key: 'notes' }) ?? '';
        await jobs.checkpoint({
          projectId: info.projectId, sessionId: info.sessionId, route: routeFromAgent(agent), llm: service(ctx, 'llm'),
          transcript: text, notes,
        });
        if (disposed) return;
        const latest = state.session(info.sessionId);
        if (latest.window === windowTokens && latest.ladder === ladder) {
          latest.fired = [...new Set([...(Array.isArray(latest.fired) ? latest.fired : []), ...crossed])];
        }
        latest.checkpointSeq = Math.max(latest.checkpointSeq ?? 0, endSeq);
        latest.projectId = info.projectId;
        latest.lastError = null;
        state.save();
        snapshots.invalidate();
      } catch (error) {
        failureUntil.set(info.sessionId, Date.now() + Math.max(0, config.checkpoint.retryCooldownMs));
        const latest = state.session(info.sessionId);
        latest.lastError = String(error?.message || error).slice(0, 500);
        try { state.save(); } catch {}
        if (!disposed && error?.name !== 'AbortError') logger.warn?.(`[mimo-memory] auto checkpoint skipped: ${error?.message || error}`);
      } finally {
        runningAuto.delete(info.sessionId);
        if (!disposed) checkAutoCheckpoint(agent);
      }
    }, 0);
    timers.add(timer);
  };

  const autoMaintenance = agent => {
    if (disposed || config.disableWrite) return;
    const info = infoOf(agent);
    if (info.isSubagent || !info.projectId || autoQueued.has(info.projectId)) return;
    if (!config.dream.auto && !config.distill.auto) return;
    autoQueued.add(info.projectId);
    const timer = setTimeout(async () => {
      timers.delete(timer);
      try {
        if (disposed) return;
        const now = Date.now();
        const project = state.project(info.projectId);
        const query = service(ctx, 'sessionQuery');
        const llm = service(ctx, 'llm');
        const route = routeFromAgent(agent);
        if (config.dream.auto && now - Number(project.lastDreamAt ?? 0) >= config.dream.intervalDays * 86400000) {
          try {
          logger.info?.('[mimo-memory] automatic Dream started');
          const result = await jobs.dream({ projectId: info.projectId, cwd: info.cwd, route, llm, sessionQuery: query });
          logger.info?.(`[mimo-memory] automatic Dream: ${result.skipped || result.summary || 'done'}`);
          } catch (error) { logger.warn?.(`[mimo-memory] automatic Dream failed: ${error?.message || error}`); }
        }
        if (config.distill.auto && Date.now() - Number(project.lastDistillAt ?? 0) >= config.distill.intervalDays * 86400000) {
          try {
          logger.info?.('[mimo-memory] automatic Distill started');
          const result = await jobs.distill({ projectId: info.projectId, cwd: info.cwd, route, llm, sessionQuery: query, dryRun: false });
          logger.info?.(`[mimo-memory] automatic Distill: ${result.skipped || result.summary || 'done'}`);
          } catch (error) { logger.warn?.(`[mimo-memory] automatic Distill failed: ${error?.message || error}`); }
        }
      } finally { autoQueued.delete(info.projectId); }
    }, 0);
    timers.add(timer);
  };

  // Mid-turn checkpoint scheduling. DSH's tokenMeter updates from provider
  // usage as the turn runs; we never take over DSH compaction or its queue.
  // The auxiliary writer runs independently and writes atomically.
  const scheduleCheck = (session, delay = 25) => {
    const id = session?.header?.id;
    if (disposed || !id || checkTimers.has(id)) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      checkTimers.delete(id);
      if (disposed) return;
      let agent;
      try { agent = service(ctx, 'agents')?.get?.(id); } catch {}
      if (agent) checkAutoCheckpoint(agent);
    }, delay);
    timers.add(timer);
    checkTimers.set(id, timer);
  };

  const memoryTool = createMemoryTool({
    getStore: () => store,
    getContext: () => ({
      scoreFloor: config.searchScoreFloor,
      reconcileOnSearch: config.reconcileOnSearch,
      resolve: agent => {
        const info = infoOf(agent);
        return { projectId: info.projectId, sessionId: info.sessionId, cwd: info.cwd };
      },
      invalidate: () => { snapshots.invalidate(); },
      authorizeWrite: (agent, locator) => authorizeWrite(agent, locator),
    }),
  });

  const jobTool = (kind, description, params) => makeTool(
    `mimo_memory_${kind}`,
    description,
    params,
    async (args, exec) => {
      const agent = exec.agent;
      const info = infoOf(agent);
      if (info.isSubagent) throw new Error('只有主会话可以执行记忆整理任务；子代理可用 memory 工具记录自己的发现。');
      ensureSeeded(agent);
      if (kind === 'checkpoint') return manualCheckpoint(agent, exec.signal);
      const opts = {
        projectId: info.projectId, cwd: info.cwd, route: routeFromAgent(agent), llm: service(ctx, 'llm'),
        sessionQuery: service(ctx, 'sessionQuery'), signal: exec.signal,
        windowDays: args.windowDays ? parsePositiveInt(args.windowDays, undefined) : undefined,
      };
      if (kind === 'dream') return jobs.dream({ ...opts, dryRun: Boolean(args.dryRun) });
      return jobs.distill({ ...opts, dryRun: args.dryRun !== false ? true : false });
    },
  );

  const tools = [
    memoryTool,
    jobTool('checkpoint', '立即为当前会话生成或更新 MiMo 风格检查点。仅在用户要求立即保存当前进展、或收尾前需要确保状态已保存时调用；自动阈值在回合中或空闲时也会触发。', {}),
    jobTool('dream', '整合近期已证实会话记录为项目长期记忆（MiMo /dream）。仅在用户明确要求 Dream、整理项目记忆时调用；默认写入（dryRun=true 预览，不写）。历史证据来自 DSH sessionQuery。', {
      windowDays: { type: 'number', description: '回看最近多少天的会话，默认取配置 dream.windowDays（7）。' },
      dryRun: { type: 'boolean', description: '只查看草稿摘要与预览，不写文件。' },
    }),
    jobTool('distill', '从近期工作流提炼可复用技能（MiMo /distill）。只应在用户明确要求 Distill 时调用；默认只预览不写入技能文件，只有 dryRun=false 才会把候选写入 DSH 原生工作区 .dsh/skills/<name>/SKILL.md。证据必须显示重复工作流，不制造资产。', {
      windowDays: { type: 'number', description: '回看最近多少天的会话，默认取配置 distill.windowDays（30）。' },
      dryRun: { type: 'boolean', description: 'true（默认）只看候选，不写入技能文件。' },
    }),
  ];
  const toolDisposers = [];
  const registrationErrors = [];
  const registeredTools = [];
  const registeredCommands = [];
  for (const def of tools) {
    try {
      const d = ctx.tools.register(def);
      if (typeof d === 'function') toolDisposers.push(d);
      registeredTools.push(def.name);
    } catch (error) {
      registrationErrors.push({ kind: 'tool', name: def.name, message: String(error?.message || error) });
      logger.error?.(`[mimo-memory] tool registration failed (${def.name}): ${error?.message || error}`);
    }
  }
  const writeDiagnostics = () => {
    try {
      fs.mkdirSync(path.join(root, 'state'), { recursive: true });
      fs.writeFileSync(path.join(root, 'state', 'runtime.json'), JSON.stringify({
        plugin: 'dsh-mimo-memory', instanceId, loadedAt, configUpdatedAt, registeredTools, registeredCommands, registrationErrors,
      }, null, 2), 'utf8');
    } catch {}
  };

  ctx.on('agent/created', ({ agent }) => {
    try {
      ensureSeeded(agent);
      autoMaintenance(agent);
    } catch (error) { logger.warn?.(`[mimo-memory] agent/created failed: ${error?.message || error}`); }
  });

  ctx.on('agent/status', ({ agent, status }) => {
    if (status !== 'idle') return;
    try {
      ensureSeeded(agent);
      checkAutoCheckpoint(agent);
      autoMaintenance(agent);
    } catch (error) { logger.warn?.(`[mimo-memory] idle maintenance failed: ${error?.message || error}`); }
  });

  ctx.on('session/event', (session, event) => {
    if (event.type === 'compaction/end' && event.data?.error === undefined) {
      try {
        const rs = state.session(session.header.id);
        rs.fired = [];
        state.save();
        snapshots.invalidate();
      } catch {}
      return;
    }
    if (event.type === 'assistant/message' || event.type === 'turn/end') scheduleCheck(session);
  });

  ctx.on('agent/pre-step', async ({ agent, step, signal }, next) => {
    const decision = await next();
    if (decision.kind !== 'enter' || signal?.aborted) return decision;
    if (decision.messages?.length === 0 && step === 1) return decision;
    const info = infoOf(agent);
    if (info.isSubagent) return decision;
    try {
      ensureSeeded(agent);
      store.reconcile();
      const text = await snapshots.build(agent.session, info.projectId, config.snapshotTokenBudget, store.revision);
      let visible;
      try { visible = lastSnapshotText(agent.session.deriveMessages()); } catch {}
      if (text === visible) return decision;
      const message = snapshotMessage(text);
      if (decision.messages?.length > 0) return { ...decision, messages: [message, ...decision.messages] };
      agent.session.append('user/message', message, { surfaceOp: 'append' });
      return decision;
    } catch (error) {
      logger.warn?.(`[mimo-memory] snapshot injection skipped: ${error?.message || error}`);
      return decision;
    }
  }, { prepend: true });

  ctx.on('loader/volatile-update', () => {
    try {
      // Volatile schema fields update in place. Rebuild the normalized view and
      // hand it to background jobs; ordinary fields still reload the bundle.
      config = resolveConfig(rawConfig);
      jobs.config = config;
      snapshots.invalidate();
      configUpdatedAt = new Date().toISOString();
      writeDiagnostics();
      logger.info?.('[mimo-memory] live configuration updated');
    } catch (error) {
      logger.warn?.(`[mimo-memory] live configuration refresh failed: ${error?.message || error}`);
    }
  });

  const registerCommands = commands => {
    if (!commands?.register) return;
    const parse = raw => {
      const text = String(raw || '').trim();
      if (!text) return { sub: 'status', rest: '' };
      const m = text.match(/^(\S+)(?:\s+([\s\S]*))?$/);
      return { sub: (m?.[1] || '').toLowerCase(), rest: (m?.[2] || '').trim() };
    };
    const runDream = async (invocation, rest) => {
      const args = rest.split(/\s+/).filter(Boolean);
      const dryRun = args.includes('--dry-run');
      const days = parsePositiveInt(args.find(x => /^\d+$/.test(x)), undefined);
      const info = infoOf(invocation.agent);
      if (info.isSubagent) return { kind: 'error', text: '子代理不能执行 Dream。' };
      try {
        const value = await jobs.dream({ projectId: info.projectId, cwd: info.cwd, route: routeFromAgent(invocation.agent), llm: service(ctx, 'llm'), sessionQuery: service(ctx, 'sessionQuery'), signal: invocation.signal, windowDays: days, dryRun });
        return { kind: 'success', text: formatJobResult('dream', value) };
      } catch (error) { return { kind: 'error', text: `Dream 失败：${error?.message || error}` }; }
    };
    const runDistill = async (invocation, rest, defaultDryRun) => {
      const args = rest.split(/\s+/).filter(Boolean);
      const dry = args.includes('--dry-run') || args.includes('--preview');
      const write = args.includes('--write');
      const days = parsePositiveInt(args.find(x => /^\d+$/.test(x)), undefined);
      const info = infoOf(invocation.agent);
      if (info.isSubagent) return { kind: 'error', text: '子代理不能执行 Distill。' };
      try {
        const value = await jobs.distill({ projectId: info.projectId, cwd: info.cwd, route: routeFromAgent(invocation.agent), llm: service(ctx, 'llm'), sessionQuery: service(ctx, 'sessionQuery'), signal: invocation.signal, windowDays: days, dryRun: dry || (!write && defaultDryRun) });
        return { kind: 'success', text: formatJobResult('distill', value) };
      } catch (error) { return { kind: 'error', text: `Distill 失败：${error?.message || error}` }; }
    };
    const help = 'MiMo Memory 命令：\n/mimo-memory status — 记忆库统计与自动任务状态\n/mimo-memory search <关键词> — BM25 搜索\n/mimo-memory remember [--global] <内容> — 追加一条已确认知识\n/mimo-memory checkpoint — 立即生成当前会话检查点\n/mimo-memory dream [天数] [--dry-run] — 整合项目记忆\n/mimo-memory distill [天数] [--dry-run|--write] — 提炼可复用技能草稿\n/dream [天数] [--dry-run]、/distill [天数] [--dry-run|--write] — 等价快捷命令';
    const handler = async invocation => {
      try {
        const { sub, rest } = parse(invocation.rawInput);
        if (sub === 'help' || sub === '?') return { kind: 'success', text: help };
        if (sub === 'status' || sub === 'info') {
          store.reconcile();
          const rows = store.stats();
          const info = infoOf(invocation.agent);
          return { kind: 'success', text: [
            `独立记忆库：${root}`, `当前项目：${info.projectId ?? '未知'}；当前会话：${info.sessionId ?? '未知'}`,
            `写入状态：${config.disableWrite ? '已停用（disableWrite=true；仍可 search/read 与注入现有记忆）' : '启用'}；快照预算：${config.snapshotTokenBudget} tokens（检查点 ${config.snapshotCaps.checkpoint} / 项目 ${config.snapshotCaps.project} / 全局 ${config.snapshotCaps.global} / 笔记 ${config.snapshotCaps.notes} / 任务 ${config.snapshotCaps.tasks}）`,
            `自动检查点：${config.checkpoint.enabled ? `开（阈值 ${config.checkpoint.thresholds === null ? '按窗口自适应' : JSON.stringify(config.checkpoint.thresholds)}）` : '关'}；Dream 自动：${config.dream.auto ? `开（每 ${config.dream.intervalDays} 天）` : '关'}；Distill 自动：${config.distill.auto ? `开（每 ${config.distill.intervalDays} 天）` : '关'}`,
            '统计：', renderStats(rows), '', help,
          ].join('\n') };
        }
        if (sub === 'search') {
          if (!rest) return { kind: 'error', text: '用法：/mimo-memory search <关键词>' };
          const result = store.search(rest, { scoreFloor: config.searchScoreFloor, limit: 10 });
          return { kind: 'success', text: formatResults(result) };
        }
        if (sub === 'remember') {
          const match = rest.match(/^(--global\s+)?([\s\S]+)$/);
          if (!match?.[2]?.trim()) return { kind: 'error', text: '用法：/mimo-memory remember [--global] <内容>' };
          const result = await remember(invocation.agent, match[2].trim(), Boolean(match[1]));
          return { kind: 'success', text: `已写入长期记忆${result.path ? `：${result.path}` : ''}` };
        }
        if (sub === 'checkpoint') {
          const value = await manualCheckpoint(invocation.agent, invocation.signal);
          return { kind: 'success', text: formatJobResult('checkpoint', value) };
        }
        if (sub === 'dream') return await runDream(invocation, rest);
        if (sub === 'distill') return await runDistill(invocation, rest, false);
        return { kind: 'error', text: `未知子命令：${sub}\n${help}` };
      } catch (error) { return { kind: 'error', text: `MiMo Memory 命令失败：${error?.message || error}` }; }
    };
    const define = (commandName, description, inputHint, fn) => {
      try {
        const def = { name: commandName, description, handler: fn };
        if (inputHint) def.input = { hint: inputHint };
        const dispose = commands.register(def);
        if (typeof dispose === 'function') toolDisposers.push(dispose);
        registeredCommands.push(commandName);
      } catch (error) {
        registrationErrors.push({ kind: 'command', name: commandName, message: String(error?.message || error) });
        logger.warn?.(`[mimo-memory] command registration failed (${commandName}): ${error?.message || error}`);
      }
    };
    define('mimo-memory', 'MiMo 风格独立长期记忆：status/search/remember/checkpoint/dream/distill', '<子命令> [参数]', handler);
    define('dream', 'MiMo Dream：整合近期会话中的已验证知识到项目记忆', '[天数] [--dry-run]', inv => runDream(inv, String(inv.rawInput || '')));
    define('distill', 'MiMo Distill：从近期工作流提炼可复用技能草稿', '[天数] [--dry-run]', inv => runDistill(inv, String(inv.rawInput || ''), false));
  };
  if (typeof ctx.inject === 'function') {
    ctx.inject(['commands'], child => {
      const commands = service(child, 'commands');
      if (commands) registerCommands(commands);
      writeDiagnostics();
    });
  } else {
    const commands = service(ctx, 'commands');
    if (commands) registerCommands(commands);
    writeDiagnostics();
  }

  ctx.effect(() => () => {
    disposed = true;
    jobs.dispose();
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    for (const dispose of toolDisposers.splice(0)) { try { dispose(); } catch {} }
    try { snapshots.invalidate(); } catch {}
    try { store.close(); } catch {}
  });
}
