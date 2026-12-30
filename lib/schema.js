import Schema from '@deepseek-ai/schemastery';
import { DEFAULT_CONFIG } from './config.js';

const nonNegativeInt = (fallback, max = Number.MAX_SAFE_INTEGER) =>
  Schema.number().min(0).max(max).step(1).default(fallback);
const positiveInt = (fallback, max = Number.MAX_SAFE_INTEGER) =>
  Schema.number().min(1).max(max).step(1).default(fallback);

/**
 * Public Cordis Config schema. Fields used by UI settings are volatile:
 * DSH can update their live references through settings/configEditor without
 * remounting the plugin. Root/caps/prompt-size fields remain ordinary and
 * take effect on the next normal plugin composition.
 */
export const Config = Schema.object({
  root: Schema.string().default('').description('Independent memory directory; empty uses DSH_MIMO_MEMORY_DIR or ~/.dsh/mimo-memory.'),
  disableWrite: Schema.boolean().default(false)
    .description('Stop all memory writes, deletes, restores and automatic writers. Search/list/read/history remain available.')
    .volatile(),
  snapshotTokenBudget: Schema.number().min(256).max(200000).step(1).default(10000)
    .description('Estimated token budget for the automatic memory snapshot.')
    .volatile(),
  snapshotCaps: Schema.object({
    checkpoint: Schema.number().min(1).max(200000).step(1).default(DEFAULT_CONFIG.snapshotCaps.checkpoint),
    project: Schema.number().min(1).max(200000).step(1).default(DEFAULT_CONFIG.snapshotCaps.project),
    global: Schema.number().min(1).max(200000).step(1).default(DEFAULT_CONFIG.snapshotCaps.global),
    notes: Schema.number().min(1).max(200000).step(1).default(DEFAULT_CONFIG.snapshotCaps.notes),
    tasks: Schema.number().min(1).max(200000).step(1).default(DEFAULT_CONFIG.snapshotCaps.tasks),
  }).default({ ...DEFAULT_CONFIG.snapshotCaps }),
  snapshotTaskFiles: Schema.number().min(1).max(20).step(1).default(3)
    .description('Maximum task progress files included in one snapshot.'),
  searchScoreFloor: Schema.number().min(0).max(1).step(0.01).default(0.15)
    .description('Relative BM25 score floor for search results.'),
  reconcileOnSearch: Schema.boolean().default(true)
    .description('Reconcile Markdown on disk before search/list/query reads. Status always reconciles.')
    .volatile(),
  checkpoint: Schema.object({
    enabled: Schema.boolean().default(true)
      .description('Automatically create a checkpoint when context pressure reaches a configured threshold.')
      .volatile(),
    thresholds: Schema.union([
      Schema.const(null),
      Schema.array(Schema.union([Schema.string(), Schema.number()])),
    ]).default(null)
      .description('null uses MiMo adaptive thresholds; [] disables automatic checkpoints; accepts percentages, K/M suffixes or absolute token counts.'),
    reservedTokens: nonNegativeInt(13000, 10000000)
      .description('Tokens reserved below the context window when clamping thresholds.'),
    maxInputChars: positiveInt(50000, 10000000)
      .description('Maximum transcript characters sent to a checkpoint writer.'),
    perEventChars: Schema.number().min(220).max(5000).step(1).default(1200)
      .description('Maximum characters retained from one transcript event.'),
    timeoutMs: positiveInt(180000, 3600000)
      .description('Checkpoint writer timeout in milliseconds.'),
    retryCooldownMs: nonNegativeInt(60000, 3600000)
      .description('Cooldown before retrying a failed automatic checkpoint.'),
    maxTokens: nonNegativeInt(0, 1000000)
      .description('Requested output cap; 0 lets the model provider decide.'),
  }),
  dream: Schema.object({
    auto: Schema.boolean().default(false)
      .description('Consolidate recent sessions into project memory on idle when due.')
      .volatile(),
    intervalDays: positiveInt(7, 365)
      .description('Days between automatic Dream runs.')
      .volatile(),
    windowDays: positiveInt(7, 365)
      .description('Lookback window for automatic Dream evidence.')
      .volatile(),
    maxSessions: positiveInt(8, 100)
      .description('Maximum project sessions reviewed by automatic Dream.')
      .volatile(),
    maxInputChars: positiveInt(80000, 10000000),
    perEventChars: Schema.number().min(220).max(5000).step(1).default(1000),
    maxOutputChars: positiveInt(24000, 1000000),
    timeoutMs: positiveInt(240000, 3600000),
    maxTokens: nonNegativeInt(0, 1000000),
  }),
  distill: Schema.object({
    auto: Schema.boolean().default(false)
      .description('Propose reusable workflow skills from recent sessions on idle when due.')
      .volatile(),
    intervalDays: positiveInt(30, 365)
      .description('Days between automatic Distill runs.')
      .volatile(),
    windowDays: positiveInt(30, 365)
      .description('Lookback window for automatic Distill evidence.')
      .volatile(),
    maxSessions: positiveInt(12, 100)
      .description('Maximum project sessions reviewed by automatic Distill.')
      .volatile(),
    maxInputChars: positiveInt(80000, 10000000),
    perEventChars: Schema.number().min(220).max(5000).step(1).default(900),
    timeoutMs: positiveInt(240000, 3600000),
    maxTokens: nonNegativeInt(0, 1000000),
  }),
});
