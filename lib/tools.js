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
      '记忆文件在 ~/.dsh/mimo-memory/{global|projects/<projectId>|sessions/<sessionId>}/<key>.md，可用 read/编辑工具直接改。',
      'search：BM25、OR 连接、中文单字与英文词均可检索正文；用 1–3 个独特词；一个词命中也可能是低相关噪声，零结果时可换更罕见词。',
      '操作：search 搜索；read 读全文（给 key 或 query）；write 原子写入（给 scopeId+key+content，或用 append 追加）；delete 删除并保留备份。写当前项目/会话时 scopeId 可省略。写入前先搜索并合并重复；不要存密钥。',
      '写入边界：主会话可写项目/全局记忆、notes、checkpoint 与自由键，但不能直接写 sessions/<id>/tasks/；子代理只能写自己会话的 tasks/<id>/*。记忆写入可以被 disableWrite 全局停用；停用后 search/read 仍可用。',
    ].join('\n'),
    params: {
      operation: { type: 'string', enum: ['search', 'read', 'write', 'delete'], description: '默认 search。' },
      query: { type: 'string', description: '搜索关键词，或 read 时与 key 二选一；SQL 特殊字符会被按普通文本检索。' },
      scope: locatorProps.scope,
      scopeId: locatorProps.scopeId,
      key: locatorProps.key,
      type: { type: 'string', description: '搜索过滤：memory、checkpoint、notes、progress 或 free。' },
      limit: { type: 'number', description: 'search 最多返回条数，默认 10，最大 50。' },
      content: { type: 'string', description: 'write 的完整 Markdown 正文（替换旧文件，若旧文件存在则创建备份）。' },
      append: { type: 'string', description: 'append 追加的 Markdown 片段；与 write 互斥，不覆盖前文。' },
    },
    async execute(args, exec) {
      const store = getStore();
      const context = getContext(exec);
      const op = args.operation || 'search';
      const resolveLocator = () => {
        const scope = args.scope || 'projects';
        const ctx = context.resolve(exec.agent);
        const scopeId = scope === 'global' ? ''
          : args.scopeId || (scope === 'projects' ? ctx.projectId : ctx.sessionId);
        if (!scopeId) throw new Error(scope === 'projects' ? '当前没有可识别的工作目录，请给 scopeId。' : '当前没有会话 ID，请给 scopeId。');
        return { scope, scopeId, key: safeKey(args.key) };
      };
      if (op === 'search') {
        const scoped = args.scope
          ? { scope: args.scope, scopeId: args.scopeId || (args.scope === 'projects' && !args.scopeId ? context.resolve(exec.agent).projectId : args.scope === 'global' ? '' : args.scopeId) }
          : {};
        return store.search(args.query || '', {
          ...scoped, type: args.type, limit: Math.min(50, Math.max(1, Math.floor(args.limit || 10))),
          reconcile: true, scoreFloor: context.scoreFloor,
        });
      }
      const loc = resolveLocator();
      if (op === 'read') {
        if (!args.key && args.query) {
          const found = store.search(args.query, { scope: loc.scope, scopeId: loc.scopeId, limit: 1 });
          if (!found.results[0]) return { results: [], total: 0, query: args.query };
          const result = found.results[0];
          return { path: result.path, content: store.read({ scope: result.scope, scopeId: result.scopeId, key: result.key }) ?? '' };
        }
        const content = store.read(loc);
        if (content === undefined) throw new Error('指定记忆不存在。');
        return { path: memoryPath(store.root, loc), content };
      }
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
      throw new Error('operation 仅支持 search、read、write、delete。');
    },
  });
}
