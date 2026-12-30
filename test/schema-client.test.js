import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { Config } from '../lib/schema.js';
import { resolveConfig } from '../lib/config.js';

const here = path.dirname(fileURLToPath(import.meta.url));

test('Config schema validates DSH input and exposes volatile references for UI settings', () => {
  const parsed = Config({ root: 'C:\\memory-test' });
  assert.equal(parsed.disableWrite.get(), false);
  assert.equal(parsed.snapshotTokenBudget.get(), 10000);
  assert.equal(parsed.reconcileOnSearch.get(), true);
  assert.equal(parsed.checkpoint.enabled.get(), true);
  assert.equal(parsed.dream.auto.get(), false);
  assert.equal(parsed.dream.intervalDays.get(), 7);
  assert.equal(parsed.dream.windowDays.get(), 7);
  assert.equal(parsed.dream.maxSessions.get(), 8);
  assert.equal(parsed.distill.auto.get(), false);
  assert.equal(parsed.distill.intervalDays.get(), 30);
  assert.equal(parsed.distill.windowDays.get(), 30);
  assert.equal(parsed.distill.maxSessions.get(), 12);
  assert.equal(parsed.root, 'C:\\memory-test');

  assert.throws(() => Config({ snapshotTokenBudget: 10 }), /snapshotTokenBudget/);
  assert.throws(() => Config({ dream: { intervalDays: 0 } }), /intervalDays/);
  assert.throws(() => Config({ disableWrite: 'yes' }), /disableWrite/);
  assert.throws(() => Config({ snapshotCaps: { checkpoint: -1 } }), /checkpoint/);

  const serialized = JSON.stringify(Config.toJSON());
  assert.match(serialized, /"volatile":true/);
});

test('resolveConfig unwraps nested Volatile references and preserves plain-object compatibility', () => {
  const parsed = Config({
    disableWrite: true,
    snapshotTokenBudget: 12000,
    reconcileOnSearch: false,
    checkpoint: { enabled: false },
    dream: { auto: true, intervalDays: 14, windowDays: 10, maxSessions: 4 },
    distill: { auto: true, intervalDays: 60, windowDays: 45, maxSessions: 20 },
  });
  assert.equal(typeof parsed.dream.intervalDays.get, 'function');
  const resolved = resolveConfig(parsed);
  assert.equal(resolved.disableWrite, true);
  assert.equal(resolved.snapshotTokenBudget, 12000);
  assert.equal(resolved.reconcileOnSearch, false);
  assert.equal(resolved.checkpoint.enabled, false);
  assert.equal(resolved.checkpoint.thresholds, null);
  assert.equal(resolved.dream.auto, true);
  assert.equal(resolved.dream.intervalDays, 14);
  assert.equal(resolved.dream.windowDays, 10);
  assert.equal(resolved.dream.maxSessions, 4);
  assert.equal(resolved.distill.auto, true);
  assert.equal(resolved.distill.intervalDays, 60);
  assert.equal(resolved.distill.maxSessions, 20);

  const plain = resolveConfig({
    root: '',
    dream: { auto: false, intervalDays: 9 },
  });
  assert.equal(plain.dream.auto, false);
  assert.equal(plain.dream.intervalDays, 9);
  assert.equal(plain.checkpoint.enabled, true);
});

test('nested volatile groups do not materialize non-volatile defaults in partial settings writes', () => {
  // DSH settings applies a nested path edit over the parent schema's default.
  // If the parent default carries non-volatile siblings, the Host rejects the
  // candidate before saving. Parent defaults therefore stay empty while each
  // child keeps its own default.
  for (const group of ['checkpoint', 'dream', 'distill']) {
    const node = Config.dict[group];
    assert.ok(node, `missing ${group} schema`);
    for (const [name, child] of Object.entries(node.dict)) {
      if (child.meta.volatile) continue;
      assert.equal(node.meta.default?.[name], undefined, `${group}.${name} must not come from the parent default`);
    }
  }
  const parsed = Config({});
  assert.equal(parsed.checkpoint.thresholds, undefined);
  assert.equal(parsed.checkpoint.enabled.get(), true);
  assert.equal(parsed.dream.auto.get(), false);
  assert.equal(parsed.dream.intervalDays.get(), 7);
  assert.equal(parsed.dream.maxSessions.get(), 8);
  assert.equal(parsed.distill.auto.get(), false);
  assert.equal(parsed.distill.windowDays.get(), 30);
});

test('client module registers the native plugin-details configuration page', () => {
  let definition;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(value) { definition = value; },
      },
    },
  };
  const clientSource = fs.readFileSync(path.join(here, '..', 'client.js'), 'utf8');
  vm.runInNewContext(clientSource, sandbox);
  assert.equal(definition.id, 'dsh-mimo-memory');
  assert.equal(typeof definition.factory, 'function');

  const react = { createElement() {}, useCallback() {}, useEffect() {}, useId() {}, useState() {} };
  const plugin = definition.factory(name => {
    assert.equal(name, 'react');
    return react;
  });
  assert.deepEqual(Array.from(plugin.inject), ['slots', 'locale', 'configForms']);

  const registeredLocales = [];
  const requestedForms = [];
  const effects = [];
  let slotRegistration;
  const ctx = {
    effect(fn) { effects.push(fn()); },
    locale: {
      register(namespace, dictionaries) {
        registeredLocales.push({ namespace, dictionaries });
        return () => {};
      },
    },
    configForms: {
      get(entryId) {
        requestedForms.push(entryId);
        return { getSnapshot() {}, subscribe() {} };
      },
    },
    slots: {
      inject(slot, callback) {
        callback();
        return () => {};
      },
      register(options, component) {
        slotRegistration = { options, component };
        return () => {};
      },
    },
  };
  plugin.apply(ctx);
  assert.equal(requestedForms[0], 'mimo-memory');
  assert.equal(slotRegistration.options.name, 'plugins.bundle.config');
  assert.equal(slotRegistration.options.key, 'dsh-mimo-memory');
  assert.equal(slotRegistration.options.locale, 'mimoMemory');
  assert.equal(typeof slotRegistration.component, 'function');
  assert.equal(registeredLocales[0].namespace, 'mimoMemory');
  assert.equal(typeof registeredLocales[0].dictionaries.zh.save, 'string');
  assert.equal(typeof registeredLocales[0].dictionaries.en.save, 'string');
  assert.equal(typeof effects[0], 'function');
  assert.match(clientSource, /\.mimo-memory-button:not\(\.is-primary\):hover:not\(:disabled\)/);
  assert.match(clientSource, /--dsw-alias-switch-thumb/);
  assert.match(clientSource, /--dsw-alias-label-primary-foreground/);
  assert.match(clientSource, /writesPausedNotice/);
  assert.match(clientSource, /const writesPaused = source\?\.disableWrite === true/);
  assert.match(clientSource, /\.mimo-memory-notice\.is-warning\{border-color:var\(--dsw-alias-state-warn-primary\);color:var\(--dsw-alias-label-primary\)\}/);
  assert.match(clientSource, /上下文与检索/);
});
