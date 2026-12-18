import fs from 'node:fs';
import path from 'node:path';
import { safeId, projectIdFor } from './paths.js';
import { truncate, estimateTokens } from './snapshot.js';
import { CHECKPOINT_TEMPLATE } from './checkpoint-format.js';

const textOf = content => (content ?? []).filter(b => b?.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n');

/** Convert only DSH's own durable session records into a bounded, untrusted-data transcript. */
export function transcriptFromEvents(events, options = {}) {
  const perEvent = Math.max(220, Math.min(5000, options.perEventChars || 1000));
  const lines = [];
  let omitted = 0;
  let pending = new Map();
  const toolNames = new Map();
  const add = (role, text) => {
    const cleaned = String(text || '').replaceAll('\r\n', '\n').trim();
    if (!cleaned) return;
    lines.push(`[${role} · seq ${options.seq ?? ''}]\n${truncate(cleaned, perEvent)}`);
  };
  for (const event of events) {
    if (event.seq < (options.fromSeq ?? 0)) continue;
    if (event.type === 'user/message') {
      if (event.data?.source?.kind !== 'user') { omitted++; continue; }
      add('用户', textOf(event.data?.message?.content ?? event.data?.content));
    } else if (event.type === 'assistant/message') {
      if (event.data?.message?.source?.kind !== 'model') { omitted++; continue; }
      const text = textOf(event.data.message.content);
      const calls = (event.data.message.content ?? []).filter(b => b?.type === 'tool-call');
      for (const call of calls) toolNames.set(call.id ?? call.callId, call.name);
      if (text) add('助手', text);
      if (calls.length) lines.push(`[调用] ${calls.map(c => `${c.name}(${truncate(c.arguments ?? '', 180)})`).join('; ')}`);
    } else if (event.type === 'tool/call') {
      toolNames.set(event.data?.callId, event.data?.name);
    } else if (event.type === 'tool/result') {
      const data = event.data ?? {};
      if (data.error || data.message?.isError) {
        add('工具错误', `工具 ${toolNames.get(data.message?.toolCallId ?? data.callId) || '未知'}：${textOf(data.message?.content) || data.error?.reason || data.error?.code || '未知错误'}`);
      } else if (options.includeToolResults) {
        add('工具结果', textOf(data.message?.content));
      }
    } else if (event.type === 'compaction/summary' && options.includeSummary !== false) {
      add('此前工作摘要', event.data?.summary ?? event.data?.text ?? '');
    }
  }
  const max = Math.max(1500, options.maxChars || 50000);
  // Keep the latest context in preference to early tool noise.
  while (estimateTokens(lines.join('\n\n')) > max && lines.length > 1) lines.shift();
  return `${lines.join('\n\n')}${lines.length ? '\n\n' : ''}${omitted ? `（已过滤 ${omitted} 条非用户/非助手记录）` : ''}`.trim();
}

export async function collectProjectSessions(sessionQuery, cwd, options = {}) {
  const all = await sessionQuery.filterSessions([{ kind: 'cwd', values: [cwd] }]);
  const cutoff = Date.now() - Math.max(1, options.windowDays || 7) * 86400000;
  return all.filter(record => {
    if (record.header?.parentSession) return false;
    if (!record.header?.createdAt || record.header.createdAt < cutoff) return false;
    if (record.header?.origin === 'subagent' || record.header?.delegationDepth > 0) return false;
    return true;
  }).sort((a, b) => (b.header?.createdAt || 0) - (a.header?.createdAt || 0))
    .slice(0, Math.max(1, options.maxSessions || 8));
}

export async function projectTranscript(sessionQuery, records, options = {}) {
  const parts = [];
  let chars = Math.max(2000, options.maxInputChars || 80000);
  let count = 0;
  let titles = new Map();
  try {
    const res = await sessionQuery.readTitleSnapshots(records.map(r => r.header.id));
    for (const r of res || []) {
      if (r?.status === 'fulfilled' && r.value?.title) {
        const t = r.value.title;
        titles.set(r.sessionId ?? r.value.session?.id, typeof t === 'string' ? t : t.title ?? t.text ?? '');
      }
    }
  } catch {}
  for (const record of records) {
    const id = record.header.id;
    let raw;
    try { raw = await sessionQuery.readSession(id); } catch { continue; }
    const events = (raw.events ?? []).filter(event => event.seq >= (raw.inheritedEventCount ?? 0));
    const text = transcriptFromEvents(events, {
      fromSeq: raw.inheritedEventCount ?? 0,
      perEventChars: options.perEventChars || 900,
      maxChars: Math.min(Math.max(1800, chars - 500), 18000),
      // MiMo's Dream/Distill agents can inspect the raw trajectory with tools.
      // The direct-call adapter gets bounded text, so include truncated normal
      // tool results as evidence instead of dropping them.
      includeToolResults: options.includeToolResults !== false,
    });
    if (text.length < 60) continue;
    const title = titles.get(id) || '';
    const head = `### 会话 ${id}${title ? ` · ${title}` : ''}`;
    const body = `${head}\n\n${text}`;
    if (estimateTokens(body) + estimateTokens(parts.join('\n\n')) > Math.floor(chars / 2.2)) break;
    parts.push(body);
    count++;
  }
  return { text: parts.join('\n\n'), sessions: count, totalCandidates: records.length };
}

export function sessionArtifacts(root, sessionId) {
  safeId(sessionId, 'sessionId');
  const dir = path.join(root, 'sessions', sessionId);
  return {
    dir,
    checkpoint: path.join(dir, 'checkpoint.md'),
    notes: path.join(dir, 'notes.md'),
    progressPath: taskId => path.join(dir, 'tasks', safeId(taskId, 'taskId'), 'progress.md'),
  };
}

export const NOTES_TEMPLATE = `# 会话笔记

> 本文件是当前会话的临时工作区，供主助手追加。由 _notes 或 memory 工具写入；检查点只整理事实，不替代本文件。
`;

/** Start a checkpoint file if absent, never overwrite an existing checkpoint. */
export function seedCheckpointAt(root, sessionId, projectId) {
  const paths = sessionArtifacts(root, sessionId);
  fs.mkdirSync(paths.dir, { recursive: true });
  let text = CHECKPOINT_TEMPLATE;
  try {
    text = fs.readFileSync(paths.checkpoint, 'utf8');
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
    fs.writeFileSync(paths.checkpoint, `${CHECKPOINT_TEMPLATE}\nProject ID: ${projectId ?? 'unknown'}\n`, { encoding: 'utf8', flag: 'wx' });
  }
  return { checkpoint: paths.checkpoint, template: text };
}

export function notesPath(root, sessionId) { return sessionArtifacts(root, sessionId).notes; }
export function progressPath(root, sessionId, taskId) { return sessionArtifacts(root, sessionId).progressPath(taskId); }
export { projectIdFor };
