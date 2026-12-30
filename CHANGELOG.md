# Changelog

## 0.3.1 — 2026-12-30

### Fixed

- Saving nested UI settings such as `dream.auto` no longer fails with the generic save error. DSH's nested settings mutation injects the parent object schema's default into the write candidate; the `checkpoint`, `dream`, and `distill` parent defaults previously contained non-volatile fields, so the Host rejected them as not volatile. Parent objects now have no aggregate values while each leaf keeps its default, so partial nested edits contain only the field being changed.
- Added a regression test asserting that nested volatile groups do not materialize non-volatile defaults in partial settings writes.

### Verification

- `npm test` passes 35/35 tests; client and module syntax checks and `git diff --check` pass.
- In the real DSH `0.4.0-rc.2` profile, `dream.auto: true` is persisted under `mimo-memory.config.dream` and accepted on plugin reload; `disableWrite: false` and `reconcileOnSearch: true` remain unchanged.
- The desktop form then changed Dream's nested `intervalDays` from 7 to 8 and saved successfully (screen showed 「已保存，立即生效」), restored it to 7 with another successful save, and persisted both changes to the profile. The plugin's `instanceId` stayed stable while `configUpdatedAt` advanced, confirming hot update rather than remount.
- Temporary diagnostic files and probe code used to isolate the Host settings path were removed.

## 0.3.0 — 2026-12-30

### Added

- Native DSH plugin-details configuration page (`plugins.bundle.config` keyed by `dsh-mimo-memory`) under **Plugins → MiMo 风格记忆 → Settings**. It exposes Dream/Distill automatic organization, checkpoint automation, snapshot budget, search reconciliation, and the write-disable safety switch.
- Standard exported `Config` schema validated by DSH/Schemastery, with an exact runtime dependency on `@deepseek-ai/schemastery@3.21.0`.
- Volatile/hot-updatable settings: `disableWrite`, `snapshotTokenBudget`, `reconcileOnSearch`, `checkpoint.enabled`, `dream.auto/intervalDays/windowDays/maxSessions`, and `distill.auto/intervalDays/windowDays/maxSessions`.
- Configuration form drafts with Save/Discard, dirty/saved/error feedback, numeric range validation, switches with accessible roles, responsive layout using only DSH theme tokens, and Chinese/English client labels.
- Runtime diagnostics now include a stable per-load `instanceId`, `loadedAt`, and `configUpdatedAt`, distinguishing live configuration updates from a plugin reload.

### Changed

- DSH profile/settings persistence is reused through the native config form service; no separate configuration file or storage was introduced. Advanced fields (`root`, snapshot caps, thresholds, timeouts, model limits) remain editable in `cordis.patch.yml` and apply on the next normal composition.
- The plugin's runtime now unwraps Cordis Volatile references into plain configuration for every operation and refreshes background jobs on `loader/volatile-update`.

### Fixed

- `memory` operations with `scope: "global"` no longer fail with a missing-session/scopeId error on read, write, or delete.
- Configuration form primary-button hover keeps readable contrast; switches now use DSH's native track/thumb theme tokens for the off and on states.
- Enabling global write pause now shows a clear warning (based on the saved effective value) that Dream, Distill, and automatic checkpoints will not run, without discarding the saved automatic-organization choices; warning body text keeps primary-label contrast and uses the warning token only for its border.
- The context group is labeled “上下文与检索 / Context and retrieval” so search reconciliation is discoverable; stale “Host-only” wording was removed from the README.

### Verification

- Expanded the isolated test suite to 34 passing tests, adding Config schema validation, Volatile unwrapping, client registration, diagnostics identity, and live hot-update behavior.
- In real DSH `0.4.0-rc.2`, `Config.listConfigs` reports `schema` and the client `plugins.bundle.config` occupant is active. The desktop form rendered and saved `reconcileOnSearch: false` (then restored to `true`); `instanceId` and `loadedAt` stayed unchanged while `configUpdatedAt` advanced, proving a live update rather than a remount.
- Screenshots and dark/light visual comparisons were unavailable because the active model cannot consume images; verification used the live accessibility tree, persisted profile state, and runtime diagnostics.

## 0.2.0 — 2026-12-30

### DSH compatibility

- Support DSH `^0.4.0-rc.2`; the previous `engines.dsh: ^0.3.0-rc.4` made DSH 0.4.0-rc.2 reject the bundle with `incompatible-version`.
- Keep the DSH 0.4 API usage verified against the running runtime: `{ prepend: true }` listener options, async `agent/pre-step` waterfall, current-session model routing, `sessionQuery`, and deferred command registration.
- Export `./package.json` alongside the existing runtime, locale, and icon exports.

### Added

- `memory(operation="list")`: browse indexed memories without a keyword, with `scope`/`scopeId`/`type`/`key` filters, `limit`/`offset` paging, and short previews instead of full bodies.
- `memory(operation="history")`: list recoverable backups created from 0.2.0 onward, including original locator, creation time, kind, and size.
- `memory(operation="restore", backup="<id>")`: atomically restore a tracked backup to its original location. A differing current file is first backed up under `backups/restore`; restoring identical content is a no-op.
- Backup sidecar metadata (`<backup>.md.json`) makes the original locator recoverable. Legacy 0.1.0 backups are left untouched and reported as untracked rather than guessed or silently migrated.

### Fixed

- `memory(operation="read", query="…")` no longer fails before searching when `key` is omitted; with no `scope` it reads the closest match across all scopes.
- `reconcileOnSearch` is now honored by `search`, `list`, and query-based `read`; `status` still forces reconciliation.
- Automatic Dream/Distill timestamps no longer advance for `--dry-run`, previews, or skipped runs. A completed non-preview Dream run now advances `lastDreamAt` even when the model changes nothing.
- Memory reads/writes/removals, backups, and snapshot directory traversal reject symlinked paths and scope/backup directories instead of following links outside the configured memory root.
- A failure while writing the backup itself now aborts the overwrite or deletion, so old memory is never replaced without its promised backup.
- Listing a `memory` key in the `sessions` scope no longer incorrectly maps it to `MEMORY`.

### Tests and docs

- Expanded the isolated test suite to 30 passing tests covering browsing, pagination, query reads, tracked/legacy backups, reversible restore, write authority, `disableWrite`, symlink rejection, backup-failure safety, reconciliation config, and job scheduling semantics.
- Updated README, plugin detail document, locale metadata, and package files for 0.2.0.

## 0.1.0

- Initial release: layered Markdown memory, SQLite FTS5/BM25 search, MiMo-style 11-section checkpoints, bounded context snapshots, Dream consolidation, and Distill workflow extraction.
