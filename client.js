window.__ModuleLoader__.load({
  id: 'dsh-mimo-memory',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useId, useState } = React;

    const NS = 'mimoMemory';
    const ENTRY_ID = 'mimo-memory';
    const PACKAGE_NAME = 'dsh-mimo-memory';

    const zh = {
      title: '记忆插件设置',
      subtitle: '调整自动整理、上下文快照和写入安全；保存后立即生效，无需重启。',
      save: '保存',
      saving: '正在保存…',
      discard: '放弃更改',
      saved: '已保存，立即生效',
      unsaved: '有未保存的更改',
      saveFailed: '保存失败，草稿已保留；配置可能已被其他位置更新或校验未通过，请重试或查看 DSH 日志。',
      loading: '正在读取配置…',
      unavailable: '当前 profile 未提供配置表单，请在 DSH 的插件管理中打开本插件。',
      readonly: '当前配置由更高优先级层管理，暂时无法从界面写入。',
      invalid: '请修正标记的数值后再保存。',
      invalidNumber: '请输入范围内的整数',
      automation: '自动整理',
      context: '上下文与检索',
      safety: '写入安全',
      dreamAuto: '自动整理项目记忆（Dream）',
      dreamAutoHint: '主会话空闲且项目到期时，回看近期会话并合并到项目 MEMORY.md；默认关闭。',
      dreamInterval: '整理间隔',
      dreamIntervalHint: '距上次成功整理满这么多天后才会再次触发。',
      dreamWindow: '回看范围',
      dreamWindowHint: '只读取最近这么多天内的会话证据。',
      dreamSessions: '最多会话数',
      dreamSessionsHint: '一次 Dream 最多读取的项目会话数量。',
      distillAuto: '自动提炼工作流技能（Distill）',
      distillAutoHint: '主会话空闲且项目到期时，从重复工作流提炼技能提案；默认关闭。',
      distillInterval: '提炼间隔',
      distillIntervalHint: '距上次成功提炼满这么多天后才会再次触发。',
      distillWindow: '回看范围',
      distillWindowHint: '只读取最近这么多天内的会话证据。',
      distillSessions: '最多会话数',
      distillSessionsHint: '一次 Distill 最多读取的项目会话数量。',
      checkpointEnabled: '自动保存会话检查点',
      checkpointHint: '上下文压力达到阈值时自动整理当前会话为 11 节检查点。',
      snapshotBudget: '上下文快照预算（tokens）',
      snapshotBudgetHint: '自动带回记忆时使用的估算上限；越大带入越多，但会占用更多上下文。',
      reconcileOnSearch: '搜索前同步磁盘变化',
      reconcileOnSearchHint: '在 search、list 和按 query 读取前对账 Markdown；关闭后需用状态命令或重启触发对账。',
      disableWrite: '停用所有记忆写入',
      disableWriteHint: '开启后会拒绝写入、删除、恢复、检查点和自动整理；仍可搜索、浏览和读取现有记忆。',
      writesPausedNotice: '全局停写生效中：Dream、Distill 和自动检查点都不会运行；自动整理参数会保留，停写后仍可搜索、浏览和读取现有记忆。',
      days: '天',
      sessions: '个',
      advancedNote: '记忆库路径、快照分节上限、模型超时等高级项仍可在 profile 的 cordis.patch.yml 中配置。',
    };

    const en = {
      title: 'Memory plugin settings',
      subtitle: 'Tune automatic organization, context snapshots, and write safety. Saved changes take effect immediately.',
      save: 'Save',
      saving: 'Saving…',
      discard: 'Discard changes',
      saved: 'Saved and applied',
      unsaved: 'Unsaved changes',
      saveFailed: 'Save failed. Your draft is preserved; the configuration may have changed elsewhere or failed validation. Retry or check the DSH log.',
      loading: 'Loading configuration…',
      unavailable: 'No configuration form is available in this profile. Open this plugin from DSH plugin management.',
      readonly: 'A higher-priority layer manages this configuration, so it cannot be changed here.',
      invalid: 'Fix the highlighted values before saving.',
      invalidNumber: 'Enter an integer within the allowed range',
      automation: 'Automatic organization',
      context: 'Context and retrieval',
      safety: 'Write safety',
      dreamAuto: 'Automatically organize project memory (Dream)',
      dreamAutoHint: 'When the main session is idle and the project is due, review recent sessions and merge durable knowledge into project MEMORY.md. Off by default.',
      dreamInterval: 'Run interval',
      dreamIntervalHint: 'Another run starts only after this many days since the last successful Dream.',
      dreamWindow: 'Lookback window',
      dreamWindowHint: 'Only sessions from this many recent days supply evidence.',
      dreamSessions: 'Maximum sessions',
      dreamSessionsHint: 'Maximum project sessions reviewed by one Dream run.',
      distillAuto: 'Automatically extract workflow skills (Distill)',
      distillAutoHint: 'When the main session is idle and the project is due, propose skills from repeated workflows. Off by default.',
      distillInterval: 'Run interval',
      distillIntervalHint: 'Another run starts only after this many days since the last successful Distill.',
      distillWindow: 'Lookback window',
      distillWindowHint: 'Only sessions from this many recent days supply evidence.',
      distillSessions: 'Maximum sessions',
      distillSessionsHint: 'Maximum project sessions reviewed by one Distill run.',
      checkpointEnabled: 'Automatically save session checkpoints',
      checkpointHint: 'When context pressure reaches a threshold, organize the current session into an 11-section checkpoint.',
      snapshotBudget: 'Context snapshot budget (tokens)',
      snapshotBudgetHint: 'Estimated upper bound for automatically carrying memory forward. Larger values include more memory but use more context.',
      reconcileOnSearch: 'Reconcile disk changes before search',
      reconcileOnSearchHint: 'Reconcile Markdown before search, list, and query reads. When off, the status command or a restart performs reconciliation.',
      disableWrite: 'Disable all memory writes',
      disableWriteHint: 'Rejects writes, deletes, restores, checkpoints, and automatic organization. Search, browse, and read stay available.',
      writesPausedNotice: 'Global write pause is active: Dream, Distill, and automatic checkpoints will not run. Automatic-organization settings are preserved, and search, browse, and read remain available.',
      days: 'days',
      sessions: 'sessions',
      advancedNote: 'Advanced options such as the memory directory, snapshot section caps, and model timeouts remain configurable in the profile cordis.patch.yml.',
    };

    const DEFAULTS = {
      'disableWrite': false,
      'snapshotTokenBudget': 10000,
      'reconcileOnSearch': true,
      'checkpoint.enabled': true,
      'dream.auto': false,
      'dream.intervalDays': 7,
      'dream.windowDays': 7,
      'dream.maxSessions': 8,
      'distill.auto': false,
      'distill.intervalDays': 30,
      'distill.windowDays': 30,
      'distill.maxSessions': 12,
    };

    const FIELDS = [
      { key: 'dream.auto', path: ['dream', 'auto'], kind: 'switch', group: 'automation', label: 'dreamAuto', hint: 'dreamAutoHint' },
      { key: 'dream.intervalDays', path: ['dream', 'intervalDays'], kind: 'number', group: 'automation', label: 'dreamInterval', hint: 'dreamIntervalHint', min: 1, max: 365, unit: 'days' },
      { key: 'dream.windowDays', path: ['dream', 'windowDays'], kind: 'number', group: 'automation', label: 'dreamWindow', hint: 'dreamWindowHint', min: 1, max: 365, unit: 'days' },
      { key: 'dream.maxSessions', path: ['dream', 'maxSessions'], kind: 'number', group: 'automation', label: 'dreamSessions', hint: 'dreamSessionsHint', min: 1, max: 100, unit: 'sessions' },
      { key: 'distill.auto', path: ['distill', 'auto'], kind: 'switch', group: 'automation', label: 'distillAuto', hint: 'distillAutoHint' },
      { key: 'distill.intervalDays', path: ['distill', 'intervalDays'], kind: 'number', group: 'automation', label: 'distillInterval', hint: 'distillIntervalHint', min: 1, max: 365, unit: 'days' },
      { key: 'distill.windowDays', path: ['distill', 'windowDays'], kind: 'number', group: 'automation', label: 'distillWindow', hint: 'distillWindowHint', min: 1, max: 365, unit: 'days' },
      { key: 'distill.maxSessions', path: ['distill', 'maxSessions'], kind: 'number', group: 'automation', label: 'distillSessions', hint: 'distillSessionsHint', min: 1, max: 100, unit: 'sessions' },
      { key: 'checkpoint.enabled', path: ['checkpoint', 'enabled'], kind: 'switch', group: 'context', label: 'checkpointEnabled', hint: 'checkpointHint' },
      { key: 'snapshotTokenBudget', path: ['snapshotTokenBudget'], kind: 'number', group: 'context', label: 'snapshotBudget', hint: 'snapshotBudgetHint', min: 256, max: 200000, unit: null },
      { key: 'reconcileOnSearch', path: ['reconcileOnSearch'], kind: 'switch', group: 'context', label: 'reconcileOnSearch', hint: 'reconcileOnSearchHint' },
      { key: 'disableWrite', path: ['disableWrite'], kind: 'switch', group: 'safety', label: 'disableWrite', hint: 'disableWriteHint' },
    ];
    const GROUPS = ['automation', 'context', 'safety'];

    function readPath(value, path) {
      let current = value;
      for (const part of path) {
        if (current === null || typeof current !== 'object') return undefined;
        current = current[part];
      }
      return current;
    }

    function toDraft(source) {
      const draft = {};
      for (const field of FIELDS) {
        const current = readPath(source, field.path);
        const value = current === undefined ? DEFAULTS[field.key] : current;
        draft[field.key] = field.kind === 'number' ? String(value) : Boolean(value);
      }
      return draft;
    }

    function sameDraft(left, right) {
      if (!left || !right) return false;
      for (const field of FIELDS) {
        if (left[field.key] !== right[field.key]) return false;
      }
      return true;
    }

    function validateDraft(draft) {
      const errors = {};
      for (const field of FIELDS) {
        if (field.kind !== 'number') continue;
        const raw = String(draft[field.key] ?? '').trim();
        const value = Number(raw);
        if (raw === '' || !Number.isFinite(value) || !Number.isInteger(value) || value < field.min || value > field.max) {
          errors[field.key] = true;
        }
      }
      return errors;
    }

    function mutationsFor(draft, original) {
      const ops = [];
      for (const field of FIELDS) {
        if (draft[field.key] === original[field.key]) continue;
        ops.push({
          op: 'set',
          path: field.path,
          value: field.kind === 'number' ? Number(String(draft[field.key]).trim()) : Boolean(draft[field.key]),
        });
      }
      return ops;
    }

    function useForm(form) {
      const [snapshot, setSnapshot] = useState(() => form.getSnapshot());
      useEffect(() => {
        // Re-read once between render and subscription so no update is missed.
        setSnapshot(form.getSnapshot());
        return form.subscribe(() => setSnapshot(form.getSnapshot()));
      }, [form]);
      return snapshot;
    }

    function ConfigPage({ t, form }) {
      const translate = useCallback(key => (typeof t === 'function' ? t(key) : (zh[key] || key)), [t]);
      const snapshot = useForm(form);
      const source = snapshot.value;
      const original = source === undefined ? null : toDraft(source);
      const [draft, setDraft] = useState(null);
      const [pending, setPending] = useState(false);
      const [message, setMessage] = useState(null);
      const headingId = useId();
      const value = draft ?? original;
      const dirty = draft !== null && original !== null && !sameDraft(draft, original);
      const errors = value ? validateDraft(value) : {};
      const invalid = Object.keys(errors).length > 0;
      const writable = snapshot.writable === true && !pending;
      // This warning describes effective behavior, so it follows the saved
      // configuration rather than an unsaved draft toggle.
      const writesPaused = source?.disableWrite === true;

      const update = useCallback((field, next) => {
        setMessage(null);
        setDraft(previous => {
          const nextDraft = { ...(previous ?? original), [field.key]: next };
          return sameDraft(nextDraft, original) ? null : nextDraft;
        });
      }, [original]);
      const discard = useCallback(() => {
        setDraft(null);
        setMessage(null);
      }, []);
      const submit = useCallback(async () => {
        if (pending || !draft || !original || !dirty || invalid || !snapshot.writable) return;
        const ops = mutationsFor(draft, original);
        if (!ops.length) return;
        setPending(true);
        setMessage(null);
        try {
          const accepted = await form.mutate(ops, snapshot.revision);
          if (accepted) {
            setDraft(null);
            setMessage('saved');
          } else {
            setMessage('saveFailed');
          }
        } catch (_error) {
          setMessage('saveFailed');
        } finally {
          setPending(false);
        }
      }, [pending, draft, original, dirty, invalid, snapshot.writable, snapshot.revision, form]);

      const statusText = message === 'saved'
        ? translate('saved')
        : message === 'saveFailed'
          ? translate('saveFailed')
          : !value
            ? translate(snapshot.status === 'loading' ? 'loading' : 'unavailable')
            : invalid
              ? translate('invalid')
              : dirty
                ? translate('unsaved')
                : '';
      const statusClass = 'mimo-memory-status' + (message === 'saveFailed' || invalid ? ' is-error' : '');

      return h('section', { className: 'mimo-memory-config', 'aria-labelledby': headingId },
        h('style', null, CSS),
        h('div', { className: 'mimo-memory-head' },
          h('div', { className: 'mimo-memory-heading' },
            h('h2', { id: headingId }, translate('title')),
            h('p', { className: 'mimo-memory-subtitle' }, translate('subtitle')),
          ),
          h('div', { className: 'mimo-memory-actions' },
            h('span', { className: statusClass, role: 'status', 'aria-live': 'polite' }, statusText),
            dirty
              ? h('button', { type: 'button', className: 'mimo-memory-button', disabled: pending, onClick: discard }, translate('discard'))
              : null,
            h('button', {
              type: 'button',
              className: 'mimo-memory-button is-primary',
              disabled: !writable || !dirty || invalid,
              onClick: () => { void submit(); },
            }, translate(pending ? 'saving' : 'save')),
          ),
        ),
        !value
          ? h('p', { className: 'mimo-memory-notice', role: 'status' },
            translate(snapshot.status === 'loading' ? 'loading' : 'unavailable'))
          : [
            writesPaused
              ? h('p', { key: 'writes-paused', className: 'mimo-memory-notice is-warning', role: 'status' }, translate('writesPausedNotice'))
              : null,
            !snapshot.writable
              ? h('p', { key: 'readonly', className: 'mimo-memory-notice', role: 'status' }, translate('readonly'))
              : null,
            ...GROUPS.map(group => {
              const fields = FIELDS.filter(field => field.group === group);
              return h('fieldset', { key: group, className: 'mimo-memory-group' },
                h('legend', null, translate(group)),
                ...fields.map(field => {
                  const controlId = `${headingId}-${field.key.replaceAll('.', '-')}`;
                  const hintId = `${controlId}-hint`;
                  const errorId = `${controlId}-error`;
                  const hasError = Boolean(errors[field.key]);
                  const hint = translate(field.hint);
                  const describedBy = hasError ? `${hintId} ${errorId}` : hintId;
                  const label = h('div', { className: 'mimo-memory-copy' },
                    h('label', { id: `${controlId}-label`, htmlFor: controlId, className: 'mimo-memory-label' }, translate(field.label)),
                    h('p', { id: hintId, className: 'mimo-memory-hint' }, hint),
                    hasError
                      ? h('p', { id: errorId, className: 'mimo-memory-error' }, translate('invalidNumber'))
                      : null,
                  );
                  const control = field.kind === 'switch'
                    ? h('button', {
                      id: controlId,
                      type: 'button',
                      role: 'switch',
                      'aria-checked': Boolean(value[field.key]),
                      'aria-labelledby': `${controlId}-label`,
                      'aria-describedby': hintId,
                      className: 'mimo-memory-switch' + (value[field.key] ? ' is-on' : ''),
                      disabled: !writable,
                      onClick: () => update(field, !value[field.key]),
                    }, h('span', { className: 'mimo-memory-knob', 'aria-hidden': true }))
                    : h('div', { className: 'mimo-memory-number' },
                      h('input', {
                        id: controlId,
                        type: 'number',
                        inputMode: 'numeric',
                        min: field.min,
                        max: field.max,
                        step: 1,
                        value: value[field.key],
                        'aria-labelledby': `${controlId}-label`,
                        'aria-describedby': describedBy,
                        'aria-invalid': hasError,
                        className: 'mimo-memory-input',
                        disabled: !writable,
                        onChange: event => update(field, event.target.value),
                      }),
                      field.unit
                        ? h('span', { className: 'mimo-memory-unit', 'aria-hidden': true }, translate(field.unit))
                        : null,
                    );
                  return h('div', { key: field.key, className: 'mimo-memory-row' }, label, control);
                }),
              );
            }),
            h('p', { key: 'advanced', className: 'mimo-memory-note' }, translate('advancedNote')),
          ],
      );
    }

    const CSS = [
      '.mimo-memory-config{display:flex;flex-direction:column;gap:16px;margin:0 0 20px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5}',
      '.mimo-memory-config *{box-sizing:border-box}',
      '.mimo-memory-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap}',
      '.mimo-memory-heading{min-width:220px;flex:1}',
      '.mimo-memory-heading h2{margin:0;font-size:16px;font-weight:600;line-height:1.4}',
      '.mimo-memory-subtitle{margin:4px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5}',
      '.mimo-memory-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap;min-height:32px}',
      '.mimo-memory-status{color:var(--dsw-alias-label-secondary);font-size:12px}',
      '.mimo-memory-status.is-error{color:var(--dsw-alias-state-error-primary)}',
      '.mimo-memory-button{appearance:none;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:6px 12px;font:inherit;font-weight:500;line-height:1.4;cursor:pointer}',
      '.mimo-memory-button:not(.is-primary):hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}',
      '.mimo-memory-button.is-primary{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base)}',
      '.mimo-memory-button.is-primary:hover:not(:disabled){border-color:var(--dsw-alias-label-primary);background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base)}',
      '.mimo-memory-button:disabled{opacity:.45;cursor:not-allowed}',
      '.mimo-memory-group{margin:0;padding:0 14px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}',
      '.mimo-memory-group legend{padding:0 4px;margin-left:2px;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:600}',
      '.mimo-memory-row{display:flex;align-items:center;justify-content:space-between;gap:24px;padding:12px 0}',
      '.mimo-memory-row + .mimo-memory-row{border-top:1px solid var(--dsw-alias-border-l1)}',
      '.mimo-memory-copy{min-width:0;flex:1}',
      '.mimo-memory-label{display:block;color:var(--dsw-alias-label-primary);font-weight:500;cursor:pointer}',
      '.mimo-memory-hint{margin:2px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5}',
      '.mimo-memory-error{margin:4px 0 0;color:var(--dsw-alias-state-error-primary);font-size:12px}',
      '.mimo-memory-number{display:flex;align-items:center;gap:6px;flex-shrink:0}',
      '.mimo-memory-input{width:96px;padding:6px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;line-height:1.4}',
      '.mimo-memory-input[aria-invalid="true"]{border-color:var(--dsw-alias-state-error-primary)}',
      '.mimo-memory-unit{min-width:28px;color:var(--dsw-alias-label-secondary);font-size:12px}',
      '.mimo-memory-switch{position:relative;flex-shrink:0;width:36px;height:20px;padding:2px;border:0;border-radius:999px;background:var(--dsw-alias-border-l3);cursor:pointer;transition:background .15s ease}',
      '.mimo-memory-switch.is-on{background:var(--dsw-alias-brand-primary)}',
      '.mimo-memory-knob{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:var(--dsw-alias-switch-thumb);transition:transform .15s ease}',
      '.mimo-memory-switch.is-on .mimo-memory-knob{background:var(--dsw-alias-label-primary-foreground)}',
      '.mimo-memory-switch.is-on .mimo-memory-knob{transform:translateX(16px)}',
      '.mimo-memory-switch:disabled{opacity:.45;cursor:not-allowed}',
      '.mimo-memory-button:focus-visible,.mimo-memory-input:focus-visible,.mimo-memory-switch:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.mimo-memory-notice{margin:0;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-size:12px}',
      '.mimo-memory-notice.is-warning{border-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-label-primary)}',
      '.mimo-memory-note{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5}',
      '@media (max-width:600px){.mimo-memory-row{align-items:flex-start;gap:12px}.mimo-memory-actions{justify-content:flex-start}}',
      '@media (prefers-reduced-motion:reduce){.mimo-memory-switch,.mimo-memory-knob{transition:none}}',
    ].join('');

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'mimo-memory: config locale');
        const form = ctx.configForms.get(ENTRY_ID);
        const BoundConfigPage = props => h(ConfigPage, { ...props, form });
        ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
          name: 'plugins.bundle.config',
          key: PACKAGE_NAME,
          locale: NS,
        }, BoundConfigPage));
      },
    };
  },
});
