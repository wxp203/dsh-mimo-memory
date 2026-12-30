/** Plugin defaults. The library is deliberately independent of any other memory package. */
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_CONFIG = {
  root: '',
  snapshotTokenBudget: 10000,
  snapshotCaps: {
    checkpoint: 4500,
    project: 3000,
    global: 1200,
    notes: 700,
    tasks: 600,
  },
  snapshotTaskFiles: 3,
  disableWrite: false,
  searchScoreFloor: 0.15,
  reconcileOnSearch: true,
  checkpoint: {
    enabled: true,
    // null = MiMo-style adaptive ladder. [] explicitly turns automatic checkpoints off.
    thresholds: null,
    reservedTokens: 13000,
    maxInputChars: 50000,
    perEventChars: 1200,
    timeoutMs: 180000,
    retryCooldownMs: 60000,
    maxTokens: 0,
  },
  dream: {
    auto: false,
    intervalDays: 7,
    windowDays: 7,
    maxSessions: 8,
    maxInputChars: 80000,
    perEventChars: 1000,
    maxOutputChars: 24000,
    timeoutMs: 240000,
    maxTokens: 0,
  },
  distill: {
    auto: false,
    intervalDays: 30,
    windowDays: 30,
    maxSessions: 12,
    maxInputChars: 80000,
    perEventChars: 900,
    timeoutMs: 240000,
    maxTokens: 0,
  },
};

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Unwrap Cordis/DSH Volatile references (and nested schema output) into plain values. */
function plainConfig(value) {
  if (isRecord(value) && typeof value.get === 'function') return plainConfig(value.get());
  if (Array.isArray(value)) return value.map(plainConfig);
  if (isRecord(value)) {
    const out = {};
    for (const [key, child] of Object.entries(value)) out[key] = plainConfig(child);
    return out;
  }
  return value;
}

function merge(base, patch) {
  const out = { ...base };
  if (!isRecord(patch)) return out;
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    out[key] = isRecord(value) && isRecord(base[key]) ? merge(base[key], value) : value;
  }
  return out;
}

export function resolveConfig(input) {
  // DSH passes Volatile references for fields declared with Schema.volatile().
  // Plain objects remain supported so library users and unit tests can keep
  // calling the plugin without the Cordis Loader.
  const plain = plainConfig(isRecord(input) ? input : {});
  const cfg = merge(DEFAULT_CONFIG, plain);
  const envRoot = process.env.DSH_MIMO_MEMORY_DIR?.trim();
  const root = path.resolve(
    typeof cfg.root === 'string' && cfg.root.trim()
      ? cfg.root.trim()
      : envRoot || path.join(os.homedir(), '.dsh', 'mimo-memory'),
  );
  return {
    ...cfg,
    root,
    snapshotTokenBudget: positive(cfg.snapshotTokenBudget, 10000),
    disableWrite: cfg.disableWrite === true,
    searchScoreFloor: nonNegative(cfg.searchScoreFloor, 0.15),
    reconcileOnSearch: cfg.reconcileOnSearch !== false,
  };
}

function positive(value, fallback) {
  return Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
}
function nonNegative(value, fallback) {
  return Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : fallback;
}

/** MiMo's default density: more checkpoints for larger context windows. */
export function defaultThresholds(windowTokens) {
  if (!(windowTokens >= 25000)) return [];
  if (windowTokens <= 200000) return ['20%', '40%', '60%', '80%'];
  if (windowTokens <= 500000) return ['10%', '20%', '30%', '40%', '50%', '60%', '70%', '80%', '90%'];
  return Array.from({ length: 18 }, (_, i) => `${(i + 1) * 5}%`);
}

/** Parse percentages, K/M suffixes, or absolute token counts. Clamp to the safe window. */
export function resolveThresholds(raw, windowTokens, reservedTokens = 13000) {
  if (!Number.isFinite(windowTokens) || windowTokens <= 0) return [];
  const maxAllowed = windowTokens - Math.max(0, Number(reservedTokens) || 0);
  if (maxAllowed <= 0) return [];
  const values = raw === null || raw === undefined ? defaultThresholds(windowTokens) : raw;
  if (!Array.isArray(values)) return [];
  const parsed = [];
  let clamped = false;
  for (const item of values) {
    let n = NaN;
    if (typeof item === 'number') n = item;
    else if (typeof item === 'string') {
      const s = item.trim().toLowerCase();
      const pct = s.match(/^(\d+(?:\.\d+)?)\s*%$/);
      const suffix = s.match(/^(\d+(?:\.\d+)?)\s*([km])$/);
      if (pct) n = Math.floor(windowTokens * Number(pct[1]) / 100);
      else if (suffix) n = Math.floor(Number(suffix[1]) * (suffix[2] === 'm' ? 1_000_000 : 1000));
      else if (/^\d+$/.test(s)) n = Number(s);
    }
    if (!Number.isFinite(n) || n <= 0) continue;
    if (n > maxAllowed) {
      if (clamped) continue;
      n = maxAllowed;
      clamped = true;
    }
    parsed.push(Math.floor(n));
  }
  return [...new Set(parsed)].sort((a, b) => a - b);
}
