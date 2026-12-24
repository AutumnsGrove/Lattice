---
title: "Retiring the timeline's one-shot prompt path"
status: planning
category: features
lastUpdated: "2026-12-03"
---

# Retiring the timeline's one-shot prompt path

The timeline writes a day through Lyra now. On 2026-12-03 Autumn called it: the new path is stronger and more complete, and the old one can go.

This is the plan for taking it out. The cutover itself is done and deployed; nothing here changes who writes a day. What is left is dead code that reads like live code, six dead columns, and the scaffolding that existed to judge the two paths.

Related: #1798 (the rewrite), #1924 #1925 #1926 (the three slices), #1927 (publishing), #1928 (backfill).

## Where this stands

The cutover took effect for **2026-11-25**. Since then, from `grove-curios-db`:

| | |
|---|---|
| Runs | 8, `2026-11-25` → `2026-12-02`, **all `done`** |
| Parked or failed | **0** |
| Turns | 8–33 (limit is 40) |
| Cost | $0.0034–$0.057 a night, ~$0.0155 average |
| Rows written | one per day, no gaps |

For comparison, #1798's judgement run on 2026-11-21 cost ~$0.012 for ~350 clipped words; these nights cost about the same for a page roughly three times as long, with vines beside the lines.

The old path is already unreachable:

- `buildVoicedPrompt` and `parseAIResponse` have no callers anywhere in the repo.
- `context.ts` is imported only by `libs/curios/src/timeline/index.ts`, so it can be re-exported.
- The five presets still carry `systemPrompt` + `buildPrompt` for a JSON reply shape no path asks for; the recipe takes `persona` only.

## What is retired, and what must survive

**Retired** (≈1,700 lines with tests):

| Area | Where |
|---|---|
| Long-horizon keyword context | `libs/curios/src/timeline/context.ts` |
| OpenRouter provider shim | `libs/curios/src/timeline/providers/openrouter.ts` |
| Prompt builder + commit budget | `voices/index.ts` (`buildVoicedPrompt`), `voices/budget.ts`, two test files |
| Prompt halves of the presets | `voices/presets/*.ts` — `systemPrompt`, `buildPrompt` |
| Response parsing | `parseAIResponse`, `stripHallucinatedLinks` in `timeline/index.ts` |
| Prompt types | `VoicePromptResult`, `PromptContextInput`, `Commit` |
| Engine barrel re-exports | `libs/engine/src/lib/index.ts` |
| Comparison runner | `workers/timeline-sync/src/compare.ts`, `compare-page.ts` (+ tests) |
| Six columns | `timeline_summaries` |

**Must survive — these are the timeline:** `generate.ts`, `recipe/*`, `day/*`, `record/*`, `summary.ts` (`writeDaySummary`), `render.ts`, `secrets.server.ts`, `Timeline.svelte`, `Heatmap.svelte`, `voices/registry.ts`, `voices/persona.ts`, the presets' identity and `persona` lines, `DEFAULT_TIMELINE_CONFIG`, `CLEAR_TOKEN_VALUE`.

## Decisions (2026-12-03)

1. **The dead columns are dropped**, badge and all. The "Day N of X" badge goes with `detected_focus` / `focus_streak`.
2. **The comparison tool is deleted.** The judgement is made; it costs a real run every time it is hit and git keeps it.
3. **The engine barrel is narrowed**, not removed: keep the symbols that still exist, drop the prompt ones, version 1.2.3. Autumn: no external consumers, and package versioning is its own problem — filed as #1927.
4. **The custom voice's ignored fields are folded into the persona.** `customSummaryInstructions` and `customGutterStyle` are saved, shown in Arbor, and never reach the model today. They are how-to-write instructions, so `resolvePersona` appends them.
5. **The backfill's own fetcher is a follow-up**, not part of this: it builds heatmap history rather than pages, and reusing the per-day fetch would multiply GitHub calls. Filed as #1928, and done as slice 4 below — by sharing the *reads* rather than the day.

## The slices (1–3)

Three PRs, merged in sequence. Each is one branch off `main` and one PR — no stacking, because CI only runs on PRs that target `main`.

### 4. The backfill shares the reader (#1928)

Landed after the three above. `day/fetch.ts` became a range read — `createGitHubClient` with `repos()`, `commits(window)` and `threads(since)` — because a day is a range of one day. The backfill route now asks for a range and groups it with `tallyDays`, which uses the same `activityOn` the night uses, so a backfilled day and a nightly day count the same things. `grep api.github.com` in `apps/aspen/src/routes/api/curios/timeline/` finds nothing.

The three things that changed in the backfill's arithmetic, each of which was a real disagreement with the nightly path:

- A commit's date is its author date **in the tenant's timezone**, not `timestamp.split("T")[0]`. A commit at 23:30 Pacific used to land on tomorrow's row.
- A pull request's own merge, squash or rebase commit is **folded** into the pull request. Five commits and a merge used to be six commits; it is now one merged pull request and four commits.
- Pull requests and issues are **counted as themselves**: `timeline_activity` gained `pulls_opened`, `pulls_merged`, `issues_opened` and `issues_closed` (`curios/013`), written by both paths, read by `/api/curios/timeline/activity` and shown in the heatmap's tooltips and totals. The day already knew this; only the prose ever said it.

Line counts stay zero unless `withLineStats` is set on the request, because the per-commit detail call is one GitHub call per commit and a year of history does not fit in an hour's allowance. A narrow backfill can ask for them.

### 1. Delete the prompt path (#1924)

Pure deletion, plus the custom-voice fix. No runtime path changes.

- Remove the files and symbols in the table above.
- Reshape `VoicePreset` to what a persona needs: `id`, `name`, `description`, `preview`, `persona`. `buildCustomVoice` stops producing a prompt and becomes the custom persona.
- `resolvePersona` composes: preset persona, plus `summaryInstructions`, plus `gutterStyle` for a custom voice.
- `timeline/index.ts` exports shrink to the live surface. `DEFAULT_TIMELINE_CONFIG` keeps importing its default model from `@autumnsgrove/lumen-registry`.
- aspen's timeline page imports `listPickableModels` from `@autumnsgrove/lumen-registry` directly (add the dependency) instead of the deleted shim.
- Narrow the engine barrel; bump `@autumnsgrove/lattice` to 1.2.3 and `@autumnsgrove/curios` to 0.2.0.
- Update the timeline section of `docs/specs/lattice-spec.md`, which still documents `buildVoicedPrompt`.

Verify: curios `test:run`, aspen unit and routes suites, Arbor timeline page renders voices + models, one nightly run unaffected (nothing on the write path moved).

### 2. Drop the comparison tool (#1926)

Small, independent, can go before or after slice 1: remove the `/compare` route from the worker, `compare.ts`, `compare-page.ts` and their tests, and the route's entry in the admin-auth gate. Keep `run-log.ts` — `reportRunOutcome` is what sends a parked night to Pulse.

Verify: worker tests green, worker deploys.

### 3. Drop the dead columns (#1925)

The only slice that touches production data, so it lands alone.

- `libs/engine/migrations/curios/012_timeline_retire_columns.sql`: six `ALTER TABLE timeline_summaries DROP COLUMN`. Plain columns, no table rebuild.
- Drop the fields from the drizzle schema in `libs/engine/src/lib/server/db/schema/curios.ts`. Do **not** edit `curios/001_initial_schema.sql` — it is already applied and recorded; a fresh DB runs 001 then 012.
- `summary.ts` stops writing them (and its test stops asserting them).
- The site load and `/api/curios/timeline` stop selecting them; `Timeline.svelte` loses the badge and `formatFocusStreak`.

Verify: migration applies to a local `grove-curios-db`; old days and new days both render; `grep detected_focus` finds only the migration and git history.

## Things worth knowing before touching it

- **The production migration ledger is healthy.** `grove-curios-db`'s `d1_migrations` holds all 11 rows (out of order, but complete), so 012 will be the only pending migration. It applies through the aspen deploy, which passes `migration-db: grove-engine-db,grove-curios-db`. The ledger mess described on #1798 has since been reconciled.
- **Nine historical days of visible behaviour.** 90 rows (2025-12-11 → 2026-11-24) render the guessed "Day N of X" badge. Dropping the columns removes it from those days too. The guess was often wrong, which is why the new path never wrote it; `continuation_of` remains as the honest version of the same fact if a badge is ever wanted back.
- **One API shape changes.** `/api/curios/timeline` stops returning `detected_focus` and `focus_streak`. Same-origin consumers only.
- **`timeline_runs` has no reader.** The record is the tenant's audit trail and is deliberately kept; nothing displays it yet. That is not part of this work.
- **Don't let the sweep take the vines.** `render.ts` and `voices/types.ts`'s `GutterComment` are live: the serialized page stores vines in that shape, and the public page renders them.

## Out of scope

- #1927 — how packages get versions and reach npm.
- #1803 — counting work in repos you contribute to, not only repos you own.
- #1800 — GitHub access through Warden.
