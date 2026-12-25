# Notes for the reviewer

Guidance for `pi-review`. Read the repository's own instructions first — `AGENT.md` is the main one, and
`CODE-STANDARDS.md`, `VERIFICATION.md` and `DESIGN.md` hold the detail. This file says only where a review's
turns are worth spending.

## What this job can run

The job checks out `refs/pull/<n>/merge` — base merged into the head, not the head alone — and installs the
whole pnpm workspace. That install covers every package in the monorepo and eats a real slice of the
20-minute budget, so decide which package the change can reach before running anything.

The commands that answer a question, cheapest first:

| Question                           | Command                                                                                   |
| ---------------------------------- | ----------------------------------------------------------------------------------------- |
| Does one package's suite pass?     | `pnpm --filter <pkg> test:run`                                                            |
| Does it type-check?                | the package's own: `pnpm check`, else `pnpm run typecheck`, else `pnpm exec tsc --noEmit` |
| Aspen, one vitest project          | `pnpm --filter grove-aspen exec vitest run --project unit` (`components`, `routes`)       |
| The engine's own tests             | `pnpm test:engine`                                                                        |
| Which packages does this PR reach? | `node .github/scripts/affected-packages.mjs <base-sha>`                                   |

Three things that surprise a reviewer who runs one command and stops:

- **`libs/engine` is consumed as built output.** A package whose tests import `@autumnsgrove/lattice` needs
  the engine built first — `pnpm --filter @autumnsgrove/lattice package` — or the test run silently uses a
  stale `dist/`. `dev-stack.sh` and CI both rebuild it; a bare `pnpm install` does not.
- **Aspen's `routes` project boots the built worker.** `test:run` runs `build:test` first, and that build
  imports `@autumnsgrove/gossamer`'s dist, so gossamer needs building too
  (`pnpm --filter @autumnsgrove/gossamer build`) or the suite fails before its first assertion.
- **CI's scope is computable.** `.github/scripts/affected-packages.mjs` is the same script the Detect
  Affected job runs: hand it the base SHA and it prints the packages, test commands and typecheck commands
  CI would run. Matching that scope is what a review should do — the runner is one ordinary machine, and a
  full sweep is how a review dies before it posts. A change to the root `package.json`,
  `pnpm-workspace.yaml`, `tsconfig.base.json` or `scripts/generate/grove-term-manifest.ts` triggers the
  full sweep in CI, so it should here too. `pnpm-lock.yaml` is deliberately not on that list: the script
  scopes a lockfile change to the importers it touched, and sweeps only when a shared resolution or
  override moved, or an importer maps to no package (the root `.` importer, or one that moved).

Two more things the script knows that a guess gets wrong: **not every package names its type-check
`check`** (some use `typecheck`, some only have a `tsconfig.json`), so take the command from
`typecheckMatrix` in its output; and **Aspen's `test:run` names projects `unit`, `components` and
`routes`** — run the one the change touches, and note that `routes` needs the build above while `unit` and
`components` do not.

## Spend them on running the thing

1. **Reproduce the bug the pull request says it fixed.** Work in a `git worktree add /tmp/lattice-probe HEAD`;
   it carries `.git` and the history, so reverting the fix inside it works. The job restores the guidance
   files this review reads from the base commit so a pull request cannot rewrite its reviewer's
   instructions, and a worktree at `HEAD` brings the pull request's own copies back: restore or
   delete them in the copy before you read them. `git archive` is the wrong tool — it carries no history and
   no ignored files, and its `tar -x -C` fails unless the directory exists. If the change touches a package
   that embeds a built frontend or the engine's `dist/`, build that in the copy first, or the revert
   comparison proves nothing.
2. **Run what the pull request claims to have run**, and compare its output with the figures in the body.
   A body that does not match the tree is a finding; a body that matches it is a reason to trust the rest.
   Keep it to the affected package: the review step is capped at 20 minutes, and a review killed before it
   posts is worth nothing.
3. **For every new test, delete the changed lines.** Does it still pass? If it does, the test is not testing
   the change, whatever its title says. Check which vitest project a new test lands in — a `*.svelte.test.ts`
   file belongs to `components`, and a test added to the wrong project may never run in CI.
4. **Derive the arithmetic** in any comment that asserts a count, a byte length, a boundary, a budget or a
   timeout. It is a claim you can check by computing it, and an off-by-a-few at an edge is the bug that
   survives both a compiler and a test suite written by the person who wrote the bug.
5. **Read a config file the way its parser will.** Both `wrangler.toml` and the Durable Objects config have
   bitten this repository: a key placed after a `[table]` or `[[array]]` header silently belongs to that
   table instead of the top level, and a Durable Object migration that is re-added breaks deploys. Where a
   change edits deploy configuration, say what the parser will see, not what the indentation suggests.
6. **Check migrations in both directions.** A schema change needs its D1 migration file in the same pull
   request; `migration-drift.yml` covers drift between environments, but a missing migration is a finding on
   the diff itself.
7. **For anything that decides pass or fail, read the exit code and the report shape it reads.** A script
   or workflow step that reports success on a failed run is the highest-severity finding in a repository
   whose gates are the definition of done. A shell step piped into `tee` without `pipefail` is the textbook
   case.

## Do not spend them on

- **Anything the hooks or the lint row already own.** Prettier and ESLint run on staged files, and CI's
  Lint row runs `pnpm lint` (`oxlint`, `eslint`, `pnpm models:ids`). Those checks own formatting, lint
  rules, and bare model ids from `libs/lumen-registry`; a finding they will fail on is not a review finding.
  Some files on `main` are already unformatted — touching one is not a finding either, and neither is the
  formatter's own diff.
- **The other guards a machine runs.** The accent-color token check, `tools/verify-engine-exports.sh`, the
  dangerous-barrel hydration guard (`// barrel-ok`), the bare-`fetch()` CSRF guard (`// csrf-ok`), the font
  header check and the README inventory check all fail their own check when they are wrong.
- **Style, naming, wording, and optional refactors.** `strictness` is `significant` for a reason. A design
  preference that no rule in `AGENT.md`, `CODE-STANDARDS.md` or `DESIGN.md` settles is not a finding.
- **Unrelated pre-existing problems.** Dead code, a stale comment or a missing test in a file the pull
  request did not change is not this review's business. Say it in one line if it is worth saying at all.

## Reporting

Post only what you ran, with the command and its output. If you could not reproduce something, say so in
one line, or drop it. Two demonstrated findings beat ten plausible ones, and "nothing found" is a good
review when it is true.
