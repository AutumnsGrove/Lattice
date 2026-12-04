# Package releases

> _Which packages reach npm, what a version means, and how a release happens._

**Last updated:** December 2026 · answers #1927

Version numbers in this repository did not describe the work, and there was no
dependable way to publish. `@autumnsgrove/lattice` was on npm at 1.2.2 while the
repository was nine months past it; `@autumnsgrove/curios` had not moved since it
was split out, through the entire Lyra timeline rewrite (#1798); and removing the
dead prompt exports from the engine barrel — a breaking change to a published
1.x — had nowhere to happen.

There are four questions and one answer to each. The workflow that carries them
is `.github/workflows/release-package.yml`.

---

## 1. Which packages are public

**A package is public exactly when its `package.json` has a `publishConfig`.**
Ten do:

| Package | Directory | On npm | Build |
| --- | --- | --- | --- |
| `@autumnsgrove/lattice` | `libs/engine` | 2.0.0 | `svelte-package` → `dist` |
| `@autumnsgrove/curios` | `libs/curios` | 0.2.0 | ships `src` |
| `@autumnsgrove/prism` | `libs/prism` | 0.1.1 | ships `src` |
| `@autumnsgrove/infra` | `libs/infra` | 0.1.2 | ships `src` |
| `@autumnsgrove/loom` | `libs/loom` | 0.1.2 | ships `src` |
| `@autumnsgrove/lumen-registry` | `libs/lumen-registry` | 0.1.1 | ships `src` |
| `@autumnsgrove/grove-crypto` | `libs/grove-crypto` | 0.1.1 | ships `src` |
| `@autumnsgrove/grove-errors` | `libs/grove-errors` | 0.1.0 | ships `src` |
| `@autumnsgrove/grove-markdown` | `libs/grove-markdown` | 0.2.0 | ships `src` |
| `@autumnsgrove/gossamer` | `libs/gossamer` | 0.2.1 | `svelte-package` → `dist` |

Everything else in `libs/` — `foliage`, `grove-agent`, `lyra`, `thorn` — is
workspace-only: it is consumed through pnpm's workspace protocol and never
installed from a registry. That is a position, not a rule to be enforced by
`private: true`, because a private package cannot be a workspace dependency.

**"Ships `src`" is a known limitation, not an accident.** Eight of these publish
TypeScript entry points, which a SvelteKit or Vite consumer compiles happily and
a plain Node consumer cannot. It is the arrangement these packages have always
had on npm, so it is not a regression introduced here — but it does mean they are
only genuinely installed by something with a bundler. Fixing it is a build step
per package and its own piece of work.

**Peers are a range, never a pin.** `pnpm pack` rewrites `workspace:*` to the
*exact* version, and an exact peer conflicts for every consumer whose version
moves — curios would have shipped `@autumnsgrove/lattice: "1.2.3"` as a peer and
refused to install beside the 2.0.0 engine it was released with. Peer entries use
`workspace:^`, which rewrites to a caret. `dependencies` stay exact on purpose.

**The two names that look alike.** `@autumnsgrove/lyra` (0.4.0, on npm) is
`AutumnsGrove/lyra`, a separate repository. `libs/lyra` here is
`@autumnsgrove/lyra-lumen`, the adapter that binds Lyra to Lumen, and it is
workspace-only. The release resolver refuses a `lyra/v…` tag here for that
reason, and says why.

**The engine barrel.** The answer to the issue's last question is that the barrel
should not re-export internals, and the way that is caught is a test rather than
a convention: `node --test .github/scripts/engine-exports.test.mjs` resolves the
package's `exports` map and re-export graph, and the `Engine Barrel Exports` CI
job runs it whenever the engine's surface moves. Drift that reaches a consumer is
a red check before it is a published mistake.

---

## 2. The semver policy

Semver for all nine packages, with the usual meaning:

- **Major** — a change that makes existing calling code wrong or fail to build:
  a removed or renamed export, a changed parameter or return shape, a new
  required field, a raised minimum Node or peer version.
- **Minor** — a new export, an optional parameter, a new option. Additive.
- **Patch** — a fix that changes behaviour nobody should have depended on, a
  documentation or dependency-only change.

**Who decides: Autumn.** There is one maintainer, so there is no release council
to convene. What matters is not the ceremony but that the decision lands in a
commit before the tag, which is what the next section enforces.

**A prerelease never becomes `latest`.** A version with a hyphen
(`0.2.0-rc.1`) publishes under the `next` dist-tag, so trying it out does not put
it in front of everybody who runs `npm install @autumnsgrove/…`. Promoting it is
a second release of the same code at `0.2.0`, not a retag.

**Breaking changes in a 0.x package** are minor versions, as the spec allows,
because nothing published has reached 1.0 except the engine. Every 0.x package
here is either unreleased or has no known external caller.

**A breaking change says so.**
`feat(api)!: drop the v1 endpoint` plus a `BREAKING CHANGE:` footer explaining
the migration. The footer also goes into the annotated tag body, which is where
the release page's Changes section is read from.

**What a release does not do:** it does not bump the version for you, and it does
not write a changelog for you. The bump is a commit in a pull request; the
changelog is the annotated tag body. Both happen before the tag, so the tag can
never be the first place a change is described.

---

## 3. The publish path

**A release is a tag.** Tag the merge commit on `main`:

```bash
git tag -a lattice/v1.3.0 -m "lattice 1.3.0

### Changes
- drop the dead timeline prompt exports (BREAKING: they were never public API)
- ..."
git push origin lattice/v1.3.0
```

The tag name is `<package>/v<version>`, using the part of the npm name after the
scope: `lattice`, `curios`, `prism`, `infra`, `loom`, `lumen-registry`,
`grove-crypto`, `grove-errors`, `grove-markdown`. The binaries keep their own
scheme (`gw/v2.0.0`) and their own workflow, `release-tools.yml`.

Pushing the tag runs `.github/workflows/release-package.yml`, which:

1. **resolves** the tag with `.github/scripts/release-tag.mjs`. It reads the
   workspace rather than a table, so the package name decides the directory —
   `lattice` is `libs/engine`, because that is what the package is called. A tag
   whose version does not match the package stops here, before anything is built,
   with a message that says what to do. A tag for a workspace-only package stops
   here too.
2. **gates** it with the check a pull request already ran: `pnpm check` and
   `pnpm test:run` for that package. A tag cannot publish what a pull request
   would have failed.
3. **publishes** from the `publish` job, the only job that may mint a token. No
   npm token is stored anywhere in this repository: npm trusted publishing
   exchanges a GitHub OIDC token for a short-lived credential, and provenance is
   attached automatically from a public repository. The package is built, packed
   with `pnpm pack` — which resolves `workspace:*` to real versions, something
   `npm publish` would ship verbatim — and the tarball's manifest is checked
   against the tag before it goes out. A version already on the registry is left
   alone, loudly, so re-running a tag is a no-op.
4. **snapshots** (the engine only — see below) and **releases**: a GitHub release
   whose body is the AI summary if one was written and the annotated tag body
   otherwise.

**One-time setup, on npmjs.com.** Trusted publishing is registered per package,
against this repository and *this workflow file*. For each of the nine packages:
Settings → Trusted Publisher → GitHub Actions, with owner `AutumnsGrove`,
repository `Lattice`, workflow filename `release-package.yml`, and no environment.
A package without that registration fails its publish with an error naming the
workflow it does not trust. There is no token to fall back to, which is the point.

**What happens when a version is bumped but not released.** Nothing. A version
number in `main` is a promise about the next release, not a release. This is the
bug #1927 was filed about, and it is now the expected state between tags: the
registry says what was published, and the workflow says what a publish would be.

**Dry run.** Actions → Release Package → Run workflow, with `tag`
`lattice/v2.0.0` and `dry_run` ticked. It resolves and gates and stops. Use it
before the first release of a package whose trust relationship you are unsure of.

**Push one tag at a time.** `git push origin a/v1.0.0 b/v1.0.0` puts every tag on
the remote but triggers the workflow **once** — found on the first real release,
where seven tags went up and only one ran. Push each tag separately, or use
`gh workflow run release-package.yml -f tag=<package>/v<version>`, which is what
the `tag` input is for. A dispatch reads the workflow from `main` and the code
from the tag, so it is also the way to re-run a release whose workflow has since
been fixed.

### The snapshot, and why it is the engine's alone

`snapshots/history.csv`, `snapshots/summaries/*.json` and
`snapshots/word-frequencies/*.json` are read by `apps/landing`'s `/journey` and
`/roadmap` pages, which join them on the release label. That is the engine's
story — 68 releases back to v0.9.92 — so the snapshot job runs only for
`@autumnsgrove/lattice`, and it labels the row `v<version>` exactly as it always
has. `curios` and the rest publish and get a release page; they do not add a row
to the engine's journey.

The snapshot is committed to `main` after a successful publish, so the journey
page never records a version that never reached anyone. It was moved here from
`auto-tag.yml`, which created its own tag and its own release for the same
version — two release pages for one release, one of them with a body the other
did not have.

**The summary's model comes from the registry.** `generate-release-summary.sh`
reads `DEEPSEEK_V4_1_FLASH_1017` out of `libs/lumen-registry/src/data/models.json`
rather than naming an id itself, and records what answered in the summary's
`model` field. It did neither before #1938: the id was hardcoded, it was still
`deepseek-v3.2` long after the rest of the platform had moved on, and the output
did not say which model wrote it. A model id in a shell script rots with nothing
to notice it.

**A summary can be regenerated.** Actions → Backfill Release Summaries → Run
workflow, with `confirm` ticked and `tag` set to the release
(`lattice/v2.0.0`). It rewrites the summary, the copy on the landing page, and
the release page from the same body builder the release run uses. Leave `tag`
empty to fill in every version in `history.csv` that has none. `previous` exists
because a version can be tagged and never published — `v1.2.3` was, so measuring
`v2.0.0` from it would have described one day of work instead of six months'.

The one other thing that stays behind is the same workflow's backfill mode, which re-reads history for
versions that predate the summaries. It is dispatch-only: nothing about a release
should run it, it costs a model call per version, and a run that lands after the
fact rewrites files the journey page has already read.

### How a release is recorded

Four places, all of them durable:

1. **The annotated tag**, whose body is the changelog. Git keeps it forever.
2. **The GitHub release**, whose page is what people read. Its body is the AI
   summary when the engine's summary was written, and the tag body otherwise.
3. **The npm publish**, with a provenance attestation tying the tarball to this
   repository and this workflow. `npm view @autumnsgrove/lattice dist.attestations`
   shows it.
4. **`snapshots/history.csv`** for the engine, one row per release, which is what
   `/journey` charts.

---

## Releasing today

```bash
# 1. Bump the version in a pull request and merge it. One line per package.
#    A break also gets a `!` and a BREAKING CHANGE: footer, per the policy above.

# 2. Tag the merge commit with the changelog as the message.
git tag -a lattice/v1.3.0 -m "lattice 1.3.0" -m "- the change, in the imperative"

# 3. Push it. The workflow does the rest.
git push origin lattice/v1.3.0
```

The first release after this lands should be `curios/v0.2.0` — the package is on
npm at 0.1.1 and the repository has been at 0.2.0 through the whole timeline
rewrite, so the name and the code are not the same thing any more.

---

## What this replaced

`.github/workflows/auto-tag.yml` tagged the engine off a `package.json` bump on
`main`, generated the snapshot and an AI summary, created a GitHub release, and
published to the **GitHub Package Registry** — a registry nothing here installs
from, under a scope that resolves to npmjs everywhere else. The tag was created by
a bot rather than by a person, so a version change on `main` published itself with
nobody deciding it was a release.

It is now split: the tag is authored, the publish is trusted rather than tokened,
and the registry is npmjs for every package. `docs/specs/lattice-spec.md` says
npmjs; it is the only registry now.
