# Vendored MiMo-Code source

These files are unmodified reference copies from
[`XiaomiMiMo/MiMo-Code`](https://github.com/XiaomiMiMo/MiMo-Code), commit
`768055cd64b941c6ee24f792c2bf07d3cdb93f73` (2026-12-18 snapshot).
MiMo-Code is MIT licensed; see `LICENSE` in this directory.

Runtime JavaScript under `dsh-mimo-memory/lib/` ports or adapts these mechanisms:

- `memory/search-text.ts`, `memory/fts-query.ts` → CJK unigram index, OR phrase query and snippet restoration.
- `memory/paths.ts` → project ID derived from SHA-256 of the absolute path; scoped layout and type detection.
- `session/checkpoint-validator.ts`, `session/checkpoint-templates.ts` → 11-section checkpoint format, Topic limits and validation rules.
- `session/prune.ts` → adaptive threshold density and reserved-context clamping.
- `session/budgeted-read.ts` → section-aware bounded reads; `lib/snapshot.js` ports the heading/instruction-preserving strategy with a conservative CJK token estimate and one hard total budget.
- `agent/prompt/checkpoint-writer.txt`, `dream.txt`, `distill.txt` → role, evidence standards, phases and output principles adapted to a direct auxiliary model call with a JSON envelope.

MiMo-Code expects a tool-using writer subagent and its own SQLite trajectory database.
DeepSeek Harness instead supplies `sessionQuery` and `llm.stream`; the adapter choices
and limitations are documented in `docs/DETAIL.md`.
