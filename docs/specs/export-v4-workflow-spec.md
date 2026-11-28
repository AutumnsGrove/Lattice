---
title: "Export V4 — Your Data, Packed and Ready to Travel"
description: "A Cloudflare Workflow that turns a Wanderer's blog into a zip they can download, built on what the platform actually offers in late 2026, replacing both ExportDO and ExportJobV2."
category: specs
specCategory: platform-services
icon: package
lastUpdated: "2026-11-30"
status: planned
aliases:
  - export-v4
  - satchel
date created: Sunday, November 30th 2026
date modified: Sunday, November 30th 2026
tags:
  - export
  - data-portability
  - cloudflare-workflows
  - r2
  - aspen
type: tech-spec
---

```
      ┌─────────────────────┐
      │   ┌───┐ ┌───┐ ┌───┐ │
      │   │📝 │ │📄 │ │🖼️ │ │      everything you made
      │   └─┬─┘ └─┬─┘ └─┬─┘ │      zipped while you wait
      │     └─────┼─────┘   │
      └───────────┼─────────┘
                  │
             ╭────▼────╮
             │  .zip   │  ──▸  downloads, opens, travels
             ╰─────────╯
```

> *Unzip it. Open it. Your grove lives on.*

Grove's data-portability promise currently resolves to a progress bar that never moves. Six attempts in
`storage_exports`, six failures, zero completions, and an eight-month silence since anyone tried
(#1742). Export V4 is the replacement: a single Cloudflare Workflow that streams a Wanderer's posts,
pages, and images into a zip in R2 and tells them when it is ready.

This spec supersedes [`export-v3-workflow-spec.md`](./export-v3-workflow-spec.md) (February 2026). V3's
instincts were right — durable execution, streaming, multipart upload — but it was written against a
platform and a codebase that have both moved, and several of its load-bearing API calls do not exist.

---

# Part I — What is actually true today

## 1.1 The three broken systems

| System | Where | State |
|---|---|---|
| `ExportDO` | `services/durable-objects/src/ExportDO.ts` (878 lines) | **The live path.** Arbor calls it via `/api/export/start`. Never completed once. |
| `ExportJobV2` | `services/amber/src/services/ExportJobV2.ts` (717 lines) | Complete-looking, wired to nothing. Amber's own `amber_exports` table. |
| `Export V3` | `docs/specs/export-v3-workflow-spec.md` | Never built. Drifted from the repo and the platform. |

Two implementations, no users, and a `storage_exports` table with two meanings. V4 replaces the first,
**leaves the second alone** (Autumn's call, 2026-11-30), and replaces the third.

## 1.2 Why `ExportDO` never finishes

Four independent defects, all still present on `main`:

1. **`libs/loom/src/base.ts:197`** — `alarm()` calls `onAlarm()` with no lazy `initialize()`. `ExportDO` is
   `blockOnInit: false`, so a cold instance has `state_data === null`, logs `"No job state on alarm"`, and
   returns **without rescheduling**. Every export dies on its first alarm. This is the `progress: 0`
   signature on all six production rows.
2. **`ExportDO.ts:380-383`** — the entire zip is built with `zipSync()` and stored as one Durable Object
   value, then read back and uploaded. A DO value cannot hold a real blog.
3. **`ExportDO.ts:566`** — `const doFetch = this.env.ZEPHYR?.fetch ?? fetch` is the detached-method bug
   (#1740): `Illegal invocation`, after the zip is already built. The email path has never once run.
4. **`ExportDO.ts:832, 872`** — the email links to `https://grove.place/arbor/export`, a page that does not
   exist. The real page is `<subdomain>.grove.place/arbor/export`.

Plus one lie: `/api/export/[id]/status` marks a job failed after 15 minutes of no movement, and
`/api/export/[id]/cancel` only writes `status = 'failed'` to D1 — the work keeps going.

V4 does not patch any of this. It deletes the DO and puts a workflow where the oralarm used to be.

**Separately, and still worth fixing:** the Loom `alarm()` gap is not an export bug, it is a Loom bug.
`ThresholdDO` and `SentinelDO` share it. That fix is small, orthogonal, and belongs in its own PR
(`libs/loom` regression test, cold-instance alarm resumes). V4 removes the feature that made it visible;
it does not excuse the bug.

## 1.3 What changed since February 2026

Everything in this table is why V3 cannot be adopted as written.

| Then (V3, Feb 2026) | Now (verified 2026-11-30) |
|---|---|
| `apps/engine`, `apps/arbor` | `apps/aspen` (Workers, SvelteKit adapter) |
| `workflow.abort()` | **Does not exist.** `instance.terminate()` (optionally `{ rollback: true }`), `pause()`, `resume()`, `restart()` |
| Workflows billed on CPU + requests only | **Steps and storage billed since 2026-08-10**: 500k steps/mo + 1 GB-month included, then $0.80/100k steps, $0.20/GB-month |
| 1,024 steps | **10,000 default**, 25,000 configurable; 50,000 concurrent instances/account |
| Step result 1 MiB, no streaming | Same 1 MiB non-stream, **plus `ReadableStream<Uint8Array>` returns** for larger binary output (counts toward state) |
| No concurrency control | **Per-workflow `concurrency.limit`** (2026-11-10) |
| Declare workflows only via `[[workflows]]` | **`exports` + `ctx.exports`** (2026-09-24) — needs Wrangler 4.139+ (local: 4.142+) |
| Workflows awkward to test | **`introspectWorkflow` / `introspectWorkflowInstance`** in `cloudflare:test`: `mockStepResult`, `mockStepError`, `disableSleeps`, `waitForStatus`, `getOutput` |
| Local dev: "not supported" | **`wrangler dev` emulates Workflows** (3.89+); `wrangler workflows … --local` (4.79+); Local Explorer |
| Feature-flag rollout via `grafts` | **No feature flags for new features** — the beta deployment is the gate |
| Errors as ad-hoc `GROVE-EXPORT-00x` strings | **Signpost catalogs only** (`API_ERRORS`, `throwGroveError`) |
| SvelteKit worker could grow exports | **Still can't**: adapter-cloudflare cannot export DO/Workflow classes (upstream PR #17708 is a Nov 2026 draft) |

Also current, and load-bearing for the design:

- **Workers**: 128 MB memory, 10,000 subrequests (paid), 30 s CPU default → **5 min configurable** (`limits.cpu_ms`). Per step: unlimited wall clock, CPU shared with the Worker.
- **R2 multipart**: parts ≥ 5 MiB and **all equal except the last**, ≤ 10,000 parts, 5 TiB object. Unfinished multipart uploads auto-abort after **7 days**. `uploadPart()` with a stream needs a known length.
- **fflate has no ZIP64**: 4 GiB archive / 4 GiB entry ceiling. Store mode (`ZipPassThrough`) keeps CPU low and sizes predictable.
- **Repo tooling**: `wrangler@4.126.0` (so `ctx.exports` is out, `[[workflows]]` is in), `@cloudflare/vitest-plugin@1.9.2` (has the Workflow introspectors).

---

# Part II — Architecture

## 2.1 The shape

```
  Wanderer                aspen (grove-aspen)              grove-export                 Cloudflare
  ────────                ──────────────────              ────────────                 ──────────
  clicks Export
      │
      ├─ POST /api/export/start ──▶ auth, tenant,          ┌────────────────┐
      │                             Threshold limit        │ ExportWorkflow │
      │                                  │ service binding │                │
      │                                  └────────────────▶│ 1. catalog     │──▶ D1 (posts/pages/media)
      │                                                    │ 2. assemble    │──▶ R2 IMAGES (read)
      │  ◀── { exportId } ─────────────────────────────────│ 3. finalize    │──▶ R2 EXPORTS (multipart write)
      │                                                    │ 4. notify      │──▶ Zephyr (email)
      │                                                    └────────────────┘
      ├─ GET /api/export/:id/status ──▶ proxy ──▶ D1 row + instance.status()   ← the truth, not a timer
      ├─ GET /api/export/:id/download ─▶ auth + R2 stream from EXPORTS_BUCKET  ← unchanged path
      └─ POST /api/export/:id/cancel ─▶ proxy ──▶ terminate() + abort multipart + D1
```

## 2.2 Why a separate Worker

The obvious V3 instinct — hang the workflow off the engine — is not available. `apps/aspen` is a
SvelteKit app whose worker entry is generated by adapter-cloudflare (`.svelte-kit/cloudflare/_worker.js`),
and **that adapter cannot export a `WorkflowEntrypoint` class**. Upstream has a draft PR for a custom
worker entrypoint; it is not in the version Grove runs. Working around it would mean a Vite plugin that
rewrites the adapter's output, which is exactly the kind of cleverness that becomes next year's
`ExportDO`.

So the workflow lives in its own Worker with its own bindings, and aspen talks to it over a **plain
service binding**. That is the shape Grove already uses for `grove-durable-objects`, `grove-zephyr`, and
`groveauth` — and it means local development works today, with no adapter changes and no `ctx.exports`.

**Do not** use a cross-script `[[workflows]]` binding from aspen to the export worker. It would work in
production and add a second way to do the same thing; the HTTP endpoint is simpler and stays testable.

## 2.3 The pieces

| Piece | Choice | Why |
|---|---|---|
| Orchestration | Cloudflare Workflow, declared as a `[[workflows]]` binding **inside `grove-export`** | 4.126 does not need `ctx.exports`; a self-binding runs locally from Wrangler 3.89 |
| Worker | new `workers/export` → `grove-export` | Owns DB + R2 + Zephyr; no SvelteKit in the path |
| ZIP | fflate `ZipPassThrough` (store, level 0) + an 8 MiB tail buffer | Amber's `ZipStreamer` proved the pattern; store mode costs no CPU and keeps the ceiling honest |
| Upload | `createMultipartUpload` → `uploadPart` (8 MiB) → `complete` | Unknown total size, no memory buffer, no `FixedLengthStream` guesswork |
| Tracking | `storage_exports` in D1 (existing table, 3 new columns) | The UI, the cron, and support already read it |
| Email | `createZephyrClient()` + `getExportReadyEmail()` | Both exist; nobody ever called them correctly |
| Cleanup | existing `webhook-cleanup` cron (7-day expiry) | Already built and running |
| Auth | aspen verifies the session + tenant; the worker is service-binding-only (`workers_dev = false`) | Same trust model as `grove-durable-objects` |

---

# Part III — The workflow

## 3.1 Four steps

```
  step: catalog ──▶ step: assemble ──▶ step: finalize ──▶ step: notify
   (checkpoint)      (checkpoint)        (checkpoint)      (checkpoint)
        │                 │                   │                 │
   ids + counts      zip in R2            row complete      email sent
   D1: querying      D1: assembling       D1: uploading     D1: notifying
   progress 5        progress 5→95        progress 97       progress 100
```

```ts
export class ExportWorkflow extends WorkflowEntrypoint<Env, ExportParams> {
	async run(event: WorkflowEvent<ExportParams>, step: WorkflowStep) {
		const params = event.payload;

		const catalog = await step.do("catalog", { retries: { limit: 3, delay: "5 seconds" } }, () =>
			this.catalog(params),
		);

		const archive = await step.do(
			"assemble",
			{ timeout: "30 minutes", retries: { limit: 2, delay: "30 seconds" } },
			() => this.assemble(params, catalog),
			{ rollback: () => this.abortArchive(params, catalog) },
		);

		const result = await step.do("finalize", () => this.finalize(params, archive));
		await step.do("notify", { retries: { limit: 3, delay: "10 seconds" } }, () =>
			this.notify(params, result),
		);

		return result;
	}
}
```

### Why four steps and not four hundred

V3 checkpointed every 25 files, which forced two problems: the zip's tail buffer has to survive between
steps, and every batch's part list has to be carried forward. Both can be done — a tail as a returned
`ReadableStream`, parts in state — and both are more machinery than a blog needs.

V4 checkpointing granularity is per *phase*. The expensive phase (`assemble`) is one step with unlimited
wall clock and 5 minutes of CPU. If it fails, it retries from the top with a fresh multipart upload; the
old one is aborted by the rollback handler, and R2 never exposes a half-written object. What V3 gained
in resumability, it lost in tail state; a 2 GB export re-copies in seconds-to-minutes, not hours.

Progress is still honest: `assemble` writes `items_done` and `progress` to D1 every 50 files, and the
status endpoint reads those columns. A working export cannot sit at `0` — `catalog` writes `progress = 5`
within seconds, and a stalled row is reported as stalled rather than silently "timed out".

## 3.2 `catalog`

```ts
type ExportParams = {
  exportId: string;    // == workflow instance id (a UUID, ≤ 100 chars)
  tenantId: string;
  userEmail: string;   // from the session, never the request body
  username: string;    // subdomain, sanitized into filenames
  includeImages: boolean;
  deliveryMethod: "email" | "download";
};

type Catalog = {
  posts: { id: string; slug: string }[];     // ids only
  pages: { id: string; slug: string }[];
  media: { id: string; r2_key: string; filename: string; size: number | null }[];
  totals: { posts: number; pages: number; images: number; bytes: number };
};
```

- Three D1 queries, tenant-scoped, ordered (`posts.created_at DESC`, `pages.display_order ASC`,
  `media.uploaded_at DESC`).
- **Ids and keys only.** Frontmatter and bodies are rendered in `assemble` from the row, so the step
  result stays a few KB and a post deleted mid-export simply disappears.
- `totals.bytes` comes from `SUM(file_size)` on media plus an estimate for text. If the projection
  exceeds **3.5 GiB** the step throws `NonRetryableError` with a plain-language message. Failing before
  the first byte is cheaper and kinder than failing at 4 GiB.
- Writes `status = 'querying'`, `progress = 5`, `item_counts`, and `expires_at = now + 7 days`.

## 3.3 `assemble`

The whole archive, one streaming pass:

```
 for each file:
   R2.get(key).body ──▶ chunk reader (1 MiB) ──▶ fflate ZipPassThrough entry
                                                        │
                                        tail buffer ◀───┘  (accumulate to exactly 8 MiB)
                                             │
                                             ▼
                                   update.uploadPart(n, 8 MiB)     ← memory peak ≈ 10 MB
                                             │
                                        every part ──▶ D1 progress
 after the last entry: zip.end() → flush the tail (last part may be smaller) → return { r2Key, uploadId, parts, bytes }
```

Rules that make it safe:

- **Never read a whole file into memory.** `R2ObjectBody.body` is a stream; push 1 MiB chunks into fflate.
  Peak memory is the tail (8 MiB) + one chunk, independent of file count and file size.
- **Parts are exactly 8 MiB except the last.** The tail buffer enforces it. 8 MiB (not 5) keeps the part
  count low (4 GiB → 512 parts) and stays clear of the minimum.
- **A missing R2 object is not an error.** Catch `R2ObjectBody === null`, append the filename to
  `skipped_images`, and keep going. The zip must never be invalid because one image was deleted.
- **Text entries are rendered here**, not in `catalog`: frontmatter via the existing
  `buildPostFrontmatter` / `escapeYamlString` logic (YAML injection is a real bug class), then the body.
- **Path traversal is impossible by construction.** Every entry name is `{kind}/{sanitize(name)}`, and
  `sanitize()` permits `[A-Za-z0-9._-]` only — no `/`, no `..`, no backslash.
- **File-count ceiling: ~9,000.** One subrequest per media read plus one per part; paid Workers allow
  10,000. Past that, `NonRetryableError` with a message that says how many files were found. (A
  chunked-per-step design removes the ceiling later; nobody has 9,000 images on Grove today.)
- **Rollback handler** aborts the multipart upload and stamps the row `failed`, so a terminated or
  errored export leaves nothing behind.

## 3.4 `finalize`

`update.complete(parts)` → `EXPORTS_BUCKET.head(r2Key)` to confirm size → one D1 write:

```sql
UPDATE storage_exports
   SET status = 'complete', progress = 100, r2_key = ?, file_size_bytes = ?,
       item_counts = ?, items_done = ?, completed_at = ?, updated_at = ?
 WHERE id = ? AND tenant_id = ?
```

`item_counts` and `items_done` must match what actually went into the zip — counted from entries written,
not from the catalog. That is the acceptance criterion from #1742, enforced by construction.

## 3.5 `notify`

- `createZephyrClient(env)` from `@autumnsgrove/lattice/zephyr` — the service-binding-aware factory, not
  `env.ZEPHYR.fetch` detached from its receiver.
- `getExportReadyEmail({ name, downloadUrl, itemCounts, fileSize, expiresAt })` from the existing template.
- `downloadUrl` = `https://{subdomain}.grove.place/arbor/export` — **the tenant's own page**, and it is
  verified by a test that fetches it.
- Email is a courtesy: if Zephyr fails after its retries, log it, leave the row `complete`, and let the
  human download from the page. `deliveryMethod: "download"` skips this step's send without changing the
  status flow (the UI polls anyway).

---

# Part IV — Zip contents

Layout is the V2/`ExportDO` layout, kept deliberately so #1223's Portable Grove shim has something stable
to build on:

```
grove-export-{subdomain}-{YYYY-MM-DD}.zip
├── README.md              # how to read this archive, counts, skipped-file note
├── manifest.json          # format_version, site, generated_at, counts, include_images
├── content-index.json     # posts/pages index (slug, title, tags, dates, path)
├── posts/{slug}.md        # frontmatter + exact markdown body
├── pages/{slug}.md
└── images/{filename}      # original bytes, full size, never a variant
```

- **Originals only.** Media comes from `IMAGES.get(media.r2_key)` — not CDN URLs, not transformed images.
- **Frontmatter is escaped**, never interpolated raw.
- **`README.md` states the truth**, including "N images could not be included because they no longer
  exist" when `skipped_images` is non-empty. Claiming a complete export while dropping files is one of
  #1742's listed sins.
- **R2 key**: `exports/{tenant_id}/{export_id}/grove-export-{subdomain}-{date}.zip`. Tenant id is a UUID
  and `subdomain` passes `sanitizeForPath()`, so the key cannot escape the tenant prefix.

---

# Part V — Data and API

## 5.1 Migration `129_exports_v4.sql`

```sql
-- Per-item progress, so the bar means something inside `assemble`.
ALTER TABLE storage_exports ADD COLUMN items_done INTEGER NOT NULL DEFAULT 0;

-- The live multipart upload, so cancel and rollback can abort it.
ALTER TABLE storage_exports ADD COLUMN upload_id TEXT;

-- Files we could not include, by name. Surfaced in README.md and the UI.
ALTER TABLE storage_exports ADD COLUMN skipped_images TEXT;

-- One active export per tenant, enforced by the database instead of a
-- check-then-insert race in two processes.
CREATE UNIQUE INDEX IF NOT EXISTS idx_exports_one_active
  ON storage_exports(tenant_id)
  WHERE status IN ('pending','querying','assembling','uploading','notifying');
```

Status values keep their existing names (`pending → querying → assembling → uploading → complete`, plus
`failed`, `cancelled`, `expired`) so the Arbor page and the cron need no rewording. `cancelled` becomes a
real state: cancel writes `cancelled`, not `failed` with "Cancelled by user" (the six production rows show
how confusing that was).

## 5.2 `grove-export` — internal API

Reachable only through a service binding (`workers_dev = false`, no route), same trust model as
`grove-durable-objects`. No public URL exists to call.

| Method | Path | Does |
|---|---|---|
| `POST` | `/exports` | Insert row, validate projection, `EXPORT_WORKFLOW.create({ id: exportId, params })`, return `{ exportId }`. `409` if a row is already active. |
| `GET` | `/exports/:id` | D1 row + `instance.status()`; adds `stalled: true` when `status` is active but `updated_at` is older than 5 minutes. The timer now *reports*, it does not lie. |
| `POST` | `/exports/:id/cancel` | `terminate({ rollback: true })` → rollback aborts the multipart and writes `cancelled`. |

Signpost errors only: `API_ERRORS.EXPORT_IN_PROGRESS`, `EXPORT_NOT_FOUND`, `VALIDATION_FAILED`,
`OPERATION_FAILED`. No new ad-hoc codes.

## 5.3 aspen — public API (auth + tenant gate)

| Route | Change |
|---|---|
| `POST /api/export/start` | Keep auth, Threshold (`export/zip-start`), audit log. **Replace the DO call** with `platform.env.EXPORT.fetch("/exports")`. Keep the D1 insert? **No** — the worker owns the write; aspen only reads. |
| `GET /api/export/[id]/status` | Proxy to `grove-export`. Drop `STALE_THRESHOLD_SECONDS`, drop the "Export timed out" write. |
| `POST /api/export/[id]/cancel` | Proxy to `grove-export`. Drop the D1-only cancel. |
| `GET /api/export/[id]/download` | **Unchanged.** Auth, UUID validation, tenant-scoped row, `410` when expired, stream from `EXPORTS_BUCKET`. |
| `GET /api/export/history` | Optional, same shape as V3's sketch. Not required for V4 to ship. |

## 5.4 `wrangler.toml` sketches

```toml
# workers/export/wrangler.toml
name = "grove-export"
main = "src/index.ts"
compatibility_date = "2025-12-01"
compatibility_flags = ["nodejs_compat"]
workers_dev = false

[[workflows]]
name = "grove-export"
binding = "EXPORT_WORKFLOW"
class_name = "ExportWorkflow"

[limits]
cpu_ms = 300_000        # 5 minutes; store-mode copies are cheap, but prove it, don't hope

[[d1_databases]]
binding = "DB"
database_name = "grove-engine-db"

[[r2_buckets]]
binding = "IMAGES"
bucket_name = "grove-media"

[[r2_buckets]]
binding = "EXPORTS_BUCKET"
bucket_name = "grove-exports"

[[services]]
binding = "ZEPHYR"
service = "grove-zephyr"
```

```toml
# apps/aspen/wrangler.toml — replaces the EXPORTS durable object binding
[[services]]
binding = "EXPORT"
service = "grove-export"
```

```toml
# scripts/dev-stack.sh — add to the wrangler multi-config group, same --persist-to
wrangler dev -c apps/aspen/wrangler.toml \
             -c workers/export/wrangler.toml \
             -c services/durable-objects/wrangler.local.toml \
             -c services/zephyr/wrangler.toml
```

---

# Part VI — Failure, cancellation, expiry

## 6.1 Cancel

1. `instance.terminate({ rollback: true })`.
2. The `assemble` step's rollback handler runs: `resumeMultipartUpload(r2Key, uploadId).abort()`, then
   `status = 'cancelled'`.
3. If the instance is already finished, cancellation is a no-op reported as `409` with the real status.
4. Belt and braces: R2 auto-aborts unfinished multipart uploads after 7 days regardless.

## 6.2 Failure

- Step retries are configured per step (`catalog` 3, `assemble` 2, `notify` 3). A step that exhausts its
  attempts throws into `run`, which is uncaught by design — an errored instance should be errored.
- The rollback handler marks the row `failed` with the **real** message
  (`error_message = error.message`), not a generic "Please try again".
- `instance.status()` is the source of truth; the status route surfaces `errored` with the instance's
  error, so support can answer "what happened" without reading Worker logs.

## 6.3 Expiry

`expires_at = created_at + 7 days`, set in `catalog`. `workers/webhook-cleanup` already deletes the R2
object and marks the row `expired`; V4 adds `r2_key = NULL` after a successful delete (it currently leaves
the key behind, so a second run tries again) and logs a one-line summary.

---

# Part VII — Security

| Risk | Handling |
|---|---|
| Cross-tenant read | Every D1 query and R2 key is `tenant_id`-scoped; `tenantId` comes from aspen's verified session, never from the request body. Download route already enforces `id AND tenant_id`. |
| Path traversal in entry names | Entry names are `{kind}/{sanitize(name)}` with `[A-Za-z0-9._-]`; no separators survive. Tested with `../../etc/passwd` and `a\b`. |
| YAML injection in frontmatter | Reuse `escapeYamlString()` (quotes, backslashes, newlines, tabs). Tested with a title containing `"\n malicious: true`. |
| Internal API abuse | Service-binding-only; `workers_dev = false`; no route. Same posture as `grove-durable-objects`. Not publicly addressable. |
| Email to someone else | `userEmail` is taken from `locals.user.email` in aspen and passed as a param; the worker never accepts an address from the client. |
| Download link leakage | Downloads stay a **proxied, authenticated route** (not a signed URL). A signed R2 URL would be shareable for an hour; the proxy re-checks the session every time. V3 proposed signed URLs — V4 rejects them. |
| Zip bomb / quota abuse | Threshold `export/zip-start` (already configured), one active export per tenant enforced by a partial unique index, 7-day expiry, and the 3.5 GiB pre-flight. |

---

# Part VIII — Sizing, honestly

| Scenario | Works? | Notes |
|---|---|---|
| 5 posts, no images | Yes | Zip well under a MB; single part. |
| 500 posts + 2 GB images (#1742's bar) | Yes | ~512 parts, ~10 MB peak memory, one `assemble` step. |
| 5,000 files, 3 GiB | Yes, if part count and subrequests hold | 5,000 reads + ~384 parts ≪ 10,000 subrequests. |
| > 4 GiB | **No — fails early and says why** | fflate has no ZIP64. Pre-flight rejects at 3.5 GiB. |
| > 9,000 files | **No — fails early and says why** | Subrequest ceiling for one step. |
| Zero posts | Yes | Valid zip containing `README.md`, `manifest.json`, `content-index.json`. |

Both ceilings are documented and loud. The right fix for either is a chunked multi-step assemble with the
tail persisted in R2 — deliberately out of scope until someone has a blog that big.

---

# Part IX — Proof

## 9.1 The suites (this is #1771's sub-issue, unblocked)

`grove-export` gets its own vitest project using `cloudflareTest`, real D1 + real R2, and the Workflow
introspectors:

```ts
await using introspector = await introspectWorkflow(env.EXPORT_WORKFLOW);
await introspector.modifyAll(async (m) => m.disableSleeps());
```

**happy** — a tenant with 3 posts, 2 pages, 4 images: `waitForStatus("complete")`, the row has a real
`r2_key`, `file_size_bytes > 0`, `item_counts` matches the zip, and `unzipSync` of the downloaded bytes
contains every expected entry with matching content.

**bad** — start with no session (`401`), another tenant's export id (`404`), download of another tenant's
export (`404`), an id that never existed (`404`), a second start while active (`409`).

**sad** —
- an R2 object missing mid-assemble → export completes, `skipped_images` names it, `README.md` says so;
- `assemble` mocked to fail (`mockStepError`) past its retries → row `failed`, real message, **no
  downloadable partial object in R2** ;
- cancel mid-assemble → `cancelled`, multipart aborted, download `410`;
- zero posts → valid empty-but-well-formed zip;
- a post deleted between `catalog` and `assemble` → still a valid zip;
- expiry → cron deletes the object and the row reads `expired`.

All `await using` / `dispose()` discipline applies: a leaked introspector leaks state into the next test.

## 9.2 Local proof (the acceptance for today's work

`dev-stack.sh` runs `grove-export` in the wrangler group. Then, with a seeded tenant:

1. `/arbor/export` → start an export with images → the progress bar advances (not just 0 → 100).
2. `wrangler workflows instances describe grove-export latest --local` shows four completed steps.
3. Download from the page → `unzip -l` shows `posts/`, `pages/`, `images/`, `manifest.json`; a sampled
   image matches its R2 bytes (`head -c` / checksum).
4. `storage_exports`: one `complete` row with `r2_key`, `file_size_bytes`, `item_counts` that match.
5. Cancel a fresh export mid-flight → row `cancelled`, no object in `grove-exports`.
6. Delete a media row's R2 object, run again → completes with a skipped-file note.

## 9.3 Verification before commit

Per `VERIFICATION.md`: `pnpm install`, `affected-packages.mjs`, then each package's own
`pnpm run check` + `pnpm test:run` (unit **and** routes for aspen), then `pnpm lint`.

---

# Part X — What gets deleted

| Thing | Action |
|---|---|
| `services/durable-objects/src/ExportDO.ts` + `ExportDO.test.ts` | **Delete**; remove the `EXPORTS` binding from `services/durable-objects/wrangler.toml`, `apps/aspen/wrangler.toml`, `app.d.ts`, `test/pool-entry.ts`, `vitest.config.ts` |
| `apps/aspen/src/routes/api/export/start/+server.ts` DO call | Replace with the service binding |
| `apps/aspen/src/routes/api/export/[id]/status` staleness logic | Replace with the proxy |
| `apps/aspen/src/routes/api/export/export.test.ts` DO-centric cases | Rewrite around the workflow |
| `services/amber/src/services/ExportJobV2.ts` | **Leave alone** (Autumn's call, 2026-11-30). Filed as a follow-up, not touched today. |
| `docs/specs/export-v3-workflow-spec.md` | Mark superseded, point here |
| `docs/specs/index.md` | Add V4 |
| `libs/loom` alarm initialisation | Separate small PR — the Loom bug outlives the feature |

---

# Part XI — Open questions

1. **Name.** The worker is `grove-export` and the class is `ExportWorkflow` — neutral, nothing depends on
   it. If this deserves a Grove name (the way Patina means backups), *Satchel* is the one I keep coming
   back to: you pack your things, buckle it, and it opens anywhere. Needs your blessing, not mine.
2. **`mode: "storage"` (Amber files).** V3 wanted one workflow for blog + storage. V4 ships blog only.
   Amber's export path is untouched, so a second mode would mean a second system in disguise. Say when.
3. **Live progress detail.** `items_done`/`progress` is enough for a bar. Do you want the UI to say
   "packing images 312 of 487"? Cheap to add, needs a decision.
4. **Beta gate.** No feature flag: this ships to `beta` first and to `main` when it is proven (#1742
   verified on a real tenant). Confirm that is the intent for something this foundational.

---

# Part XII — Build order

```
1. workers/export scaffold       → verify: wrangler dev boots, /exports answers over the binding
2. Migration 129 + D1 reads      → verify: existing rows read, index rejects a second active row
3. catalog step                  → verify: introspectWorkflow shows counts; D1 progress = 5
4. assemble (zip + multipart)    → verify: 4 images, unzipSync opens, bytes match R2
5. finalize + notify             → verify: complete row + email JSON at the Zephyr stub
6. aspen proxies (start/status/cancel) → verify: routes suite, 401/404/409
7. happy/bad/sad suites          → verify: named exactly that, all green
8. delete ExportDO               → verify: no EXPORTS binding anywhere, affected typecheck green
9. local proof (9.2)             → verify: a real zip on this machine, opened
10. docs + issue updates         → verify: v3 marked superseded, #1742 checklist updated
```

<!--
Chosen, not inherited: separate worker over adapter hacks; four steps over per-batch checkpointing;
8 MiB parts over 5; a proxy download over signed URLs; cancel via terminate({rollback:true}) over a D1
write that changes nothing. Each one trades theoretical elegance for something that can be tested on
this machine today.
-->
