import { safeKey, memoryPath } from './paths.js';

/** Native DSH tool definition without importing a runtime package. */
function tool({ name, description, params, execute }) {
  return {
    name, description,
    parameters: { type: 'object', properties: params },
    output: {
      schema: {},
      render(_args, value) {
        return [{ type: 'text', text: value && typeof value.render === 'string' ? value.render
          : typeof value === 'string' ? value : JSON.stringify(value, null, 2) }];
      },
    },
    execute: async (args, exec) => {
      const value = await execute(args ?? {}, exec);
      return JSON.parse(JSON.stringify({ render: renderValue(value), ...value }));
    },
  };
}

function renderValue(value) {
  if (typeof value === 'string') return value;
  if (value?.operation === 'list') {
    const lines = [`共 ${value.total} 个记忆文件（偏移 ${value.offset}，本次 ${value.entries.length} 个）。`];
    if (!value.entries.length) lines.push('没有匹配的记忆文件。');
    for (const entry of value.entries) {
      lines.push('', `- ${entry.scope}${entry.scopeId ? `/${entry.scopeId}` : ''}/${entry.key} · ${entry.type} · ${entry.chars} 字符`,
        `  ${entry.path}`, entry.preview);
    }
    return lines.join('\n');
  }
  if (value?.operation === 'history') {
    const lines = [`共 ${value.total} 个可恢复备份。${value.untracked ? `另有 ${value.untracked} 个旧版或未受管备份仅保留在磁盘，无法按 ID 恢复。` : ''}`];
    if (!value.backups.length) lines.push('没有匹配的受管备份。');
    for (const item of value.backups) {
      lines.push('', `- ${item.id}`, `  ${item.createdAt} · ${item.scope}${item.scopeId ? `/${item.scopeId}` : ''}/${item.key} · ${item.chars} 字符 · 来源 ${item.kind}`);
    }
    if (value.backups.length) lines.push('', '用 memory(operation="restore", backup="<上述 id>") 恢复；恢复前会再备份当前文件。');
    return lines.join('\n');
  }
  if (value?.operation === 'restore') {
    if (value.unchanged) return `记忆内容与该备份一致，无需恢复。\n${value.path}`;
    return `已从备份恢复记忆。\n目标：${value.path}\n来源：${value.source}\n恢复前备份：${value.previousBackup || '无（目标原先不存在）'}`;
  }
  if (value?.results) {
    const lines = [`共检索到 ${value.total ?? value.results.length} 条（BM25 排序，命中数不是语义置信度）。`];
    if (!value.results.length) lines.push('没有匹配。换更独特的词重试，例如项目名、函数名或 ID。');
    for (const r of value.results) {
      lines.push(`\n### ${r.path}`, `作用域：${r.scope}${r.scopeId ? `/${r.scopeId}` : ''}；类型：${r.type}；得分：${Number(r.score).toFixed(3)}`, r.snippet || r.body || '');
    }
    return lines.join('\n');
  }
  if (value?.content !== undefined) return `记忆原文 ${value.path || ''}\n\n${value.content}`;
  if (value?.written) return `已${value.written === 'updated' ? '更新' : '写入'}记忆。\n${value.path}\n备份：${value.backup || '无'}`;
  if (value?.removed !== undefined) return `记忆删除：${value.removed ? '已删除' : '文件本就存在或删除情况请见原结果'}。${value.backup ? `备份：${value.backup}` : ''}`;
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

const locatorProps = {
  scope: { type: 'string', enum: ['global', 'projects', 'sessions'], description: 'global 跨项目；projects 共享项目；sessions 只归一个会话。' },
  scopeId: { type: 'string', description: 'projects 传工作区哈希 ID，sessions 传会话 ID；global 留空。' },
  key: { type: 'string', description: '文件名键（不带 .md）：global/projects 用 MEMORY，会话用 checkpoint、notes、tasks/<id>/progress 或自定义标题。' },
};

export function createMemoryTool({ getStore, getContext }) {
  return tool({
    name: 'memory',
    description: [
      '独立 MiMo 记忆库的读写与全文检索。查过去记过什么、核对项目规则或偏好、保存经确认的持久事实时调用；普通任务文件检索仍用 grep/glob。',
      '记忆文件在配置的记忆根目录（默认 ~/.dsh/mimo-memory）的 {global|projects/<projectId>|sessions/<sessionId>}/<key>.md，可用 read/编辑工具直接改。',
      'search：BM25、OR 连接、中文单字与英文词均可检索正文；用 1–3 个独特词；一个词命中也可能是低相关噪声，零结果时可换更罕见词。',
      '操作：search 搜索；list 浏览记忆文件；read 读全文（给 key，或给 query 读取最相近的一条）；write 原子写入（给 scopeId+key+content，或用 append 追加）；delete 删除并保留备份；history 查看可恢复的受管备份；restore 用 history 返回的 backup id 恢复，恢复前会备份当前文件。写当前项目/会话时 scopeId 可省略。写入前先搜索并合并重复；不要存密钥。',
      '写入边界：主会话可写项目/全局记忆、notes、checkpoint 与自由键，但不能直接写 sessions/<id>/tasks/；子代理只能写自己会话的 tasks/<id>/*。记忆写入可以被 disableWrite 全局停用；停用后 search/read 仍可用。',
    ].join('\n'),
    params: {
      operation: { type: 'string', enum: ['search', 'list', 'read', 'write', 'delete', 'history', 'restore'], description: '默认 search。' },
      query: { type: 'string', description: '搜索关键词，或 read 时与 key 二选一；SQL 特殊字符会被按普通文本检索。' },
      scope: locatorProps.scope,
      scopeId: locatorProps.scopeId,
      key: locatorProps.key,
      type: { type: 'string', description: '搜索过滤：memory、checkpoint、notes、progress 或 free。' },
      limit: { type: 'number', description: 'search 默认 10、最大 50；list/history 默认 20、最大 100。' },
      offset: { type: 'number', description: 'list/history 的分页偏移，默认 0。' },
      content: { type: 'string', description: 'write 的完整 Markdown 正文（替换旧文件，若旧文件存在则创建备份）。' },
      append: { type: 'string', description: 'append 追加的 Markdown 片段；与 write 互斥，不覆盖前文。' },
      backup: { type: 'string', description: 'restore 使用的受管备份 id；先通过 history 获取。' },
    },
    async execute(args, exec) {
      const store = getStore();
      const context = getContext(exec);
      const op = args.operation || 'search';
      const reconcile = context.reconcileOnSearch !== false;
      const current = () => context.resolve(exec.agent);
      const scopeFilter = () => {
        if (!args.scope) {
          if (args.scopeId) throw new Error('指定 scopeId 时也需要 scope。');
          return {};
        }
        const scope = args.scope;
        if (scope === 'global') return { scope: 'global', scopeId: '' };
        const ctx = current();
        const scopeId = args.scopeId || (scope === 'projects' ? ctx.projectId : ctx.sessionId);
        if (!scopeId) throw new Error(scope === 'projects' ? '当前没有可识别的工作目录，请给 scopeId。' : '当前没有会话 ID，请给 scopeId。');
        return { scope, scopeId };
      };
      const resolveLocator = () => {
        const scope = args.scope || 'projects';
        const ctx = current();
        const scopeId = scope === 'global' ? ''
          : args.scopeId || (scope === 'projects' ? ctx.projectId : ctx.sessionId);
        if (scope !== 'global' && !scopeId) throw new Error(scope === 'projects' ? '当前没有可识别的工作目录，请给 scopeId。' : '当前没有会话 ID，请给 scopeId。');
        return { scope, scopeId, key: safeKey(args.key) };
      };
      if (op === 'search') {
        return store.search(args.query || '', {
          ...scopeFilter(), type: args.type, limit: Math.min(50, Math.max(1, Math.floor(args.limit || 10))),
          reconcile, scoreFloor: context.scoreFloor,
        });
      }
      if (op === 'list' || op === 'history') {
        const filters = scopeFilter();
        if (args.type) filters.type = args.type;
        if (args.key) filters.key = safeKey(args.key);
        const paging = {
          ...filters, limit: Math.min(100, Math.max(1, Math.floor(args.limit || 20))),
          offset: Math.max(0, Math.floor(args.offset || 0)),
        };
        if (op === 'list') {
          return { operation: 'list', ...store.list({ ...paging, reconcile }) };
        }
        const { entries, ...rest } = store.listBackups(paging);
        return { operation: 'history', ...rest, backups: entries };
      }
      if (op === 'restore') {
        if (typeof args.backup !== 'string' || !args.backup) throw new Error('restore 需要 history 返回的 backup id。');
        const source = store.readBackup(args.backup);
        context.authorizeWrite?.(exec.agent, source.locator, 'restore');
        const out = store.restoreBackup(args.backup);
        context.invalidate();
        return { operation: 'restore', ...out };
      }
      if (op === 'read') {
        if (!args.key && args.query) {
          const found = store.search(args.query, {
            ...scopeFilter(), limit: 1, reconcile, scoreFloor: context.scoreFloor,
          });
          if (!found.results[0]) return { results: [], total: 0, query: args.query };
          const result = found.results[0];
          return { path: result.path, content: store.read({ scope: result.scope, scopeId: result.scopeId, key: result.key }) ?? '' };
        }
        const loc = resolveLocator();
        const content = store.read(loc);
        if (content === undefined) throw new Error('指定记忆不存在。');
        return { path: memoryPath(store.root, loc), content };
      }
      const loc = resolveLocator();
      if (op === 'write') {
        context.authorizeWrite?.(exec.agent, loc, 'write');
        const exists = store.read(loc);
        if (args.content === undefined && args.append === undefined) throw new Error('write 需要 content 或 append。');
        if (args.content !== undefined && args.append !== undefined) throw new Error('content 与 append 只能二选一。');
        const content = args.content !== undefined ? args.content : `${exists || ''}${exists && !exists.endsWith('\n') ? '\n' : ''}${args.append}\n`;
        if (!content.trim()) throw new Error('不能写入空白记忆；删除请使用 delete。');
        const written = store.write(loc, content, { backup: exists !== undefined });
        context.invalidate();
        return { written: exists === undefined ? 'created' : 'updated', path: written.path, backup: written.backup || '' };
      }
      if (op === 'delete') {
        context.authorizeWrite?.(exec.agent, loc, 'delete');
        const out = store.remove(loc, { backup: true });
        context.invalidate();
        return { removed: out.removed, path: out.path, backup: out.backup || '' };
      }
      throw new Error('operation 仅支持 search、list、read、write、delete、history、restore。');
    },
  });
}
