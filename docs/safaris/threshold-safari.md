# Threshold Safari — The Rate Limiter, Endpoint by Endpoint

> Seven stops across two config maps, three storage backends, four adapters and
> thirty call sites. Nobody could answer "what are this Wanderer's limits?" without
> reading four files. This is the drive that makes that answerable.
>
> **Filed for**: #1886
> **Observed**: 2026-11-30, at `ab86eeb0f`
> **Scope per stop**: what it is, what actually runs, what should be

---

## Route Map

| # | Stop | Condition | Headline |
| --- | --- | --- | --- |
| 1 | `platform/threshold/` core | 🟠 Wilting | The config-map machinery is **never called in production** |
| 2 | `server/rate-limits/` | 🟠 Wilting | Deprecated shim, one dead importer, a **second** truth, duplicated abuse logic |
| 3 | `ThresholdDO` | 🟢 Thriving | Sound, with one arithmetic bug and no way to enumerate keys |
| 4 | Bindings (`wrangler.toml`) | 🟡 Growing | `plant` has no `THRESHOLD` **and no `CACHE_KV`** — its limit is silently off |
| 5 | The 30 call sites | 🟠 Wilting | 20 hardcode their own numbers; 3 read config |
| 6 | `docs/patterns/threshold-pattern.md` | 🟠 Wilting | 944 lines describing **two layers that do not exist** |
| 7 | Operator reset hatch | 🟡 Growing | Works and is well-guarded, but unusable without reading source |

**Survey totals** — production call sites: **30**. DO-backed: **20**. KV-backed: **10**.
Hardcoded limits: **20**. Config-driven: **3** (`getEndpointLimitByKey`) + **5** local constants.
Calls to `checkEndpoint` / `checkTier` / `checkTenant`: **0**.

---

## 1. Core — `libs/engine/src/lib/platform/threshold/`

**What it is.** A clean little machine: `Threshold` (214 lines) over a `ThresholdStore`
interface (`types.ts`, 35 lines), with `stores/{kv,do,d1}.ts` and `adapters/{sveltekit,hono,worker}.ts`.
`factory.ts` (52 lines) picks a backend: DO if `THRESHOLD` **and** an `identifier`,
else KV if `CACHE_KV`, else `null`.

**What actually runs.** Almost none of the interesting half.

```
checkEndpoint()  →  0 production callers
checkTier()      →  0 production callers
checkTenant()    →  0 production callers (only checkTenant → checkTier, internal)
```

The consequence is sharper than "unused code":

- `ENDPOINT_MAP` — the 37-key `method:path` table — is consulted by nothing except
  `checkEndpoint` and Thorn's `rate-check.ts`. Every route that could have used it
  passes an explicit key instead.
- `checkEndpoint` is the **only** place that sets `failMode: "closed"` for `auth/*`.
  Since nobody calls it, **no auth limit fails closed through this path**. Two call
  sites (`auth/callback`, `arbor/settings/links`) set `failMode: "closed"` / read
  config by hand — those are the exceptions that prove the rule.
- `stores/d1.ts` (`ThresholdD1Store`) is imported by **nobody**. Its own comment is
  cited by `ThresholdDO.ts:110` as "the same pattern", but the class is unreachable.
- Tier limits (`TIERS[tier].rateLimits`) are read only by `checkTier`. Since `checkTier`
  is never called, **tier-based rate limiting is not enforced anywhere in the Grove
  runtime**. It exists as data with no consumer.

**Sketch.**

1. Adopt `checkEndpoint` for real, or delete it. Half-a-path is worse than either.
2. If adopting: every call site becomes
   `threshold.checkEndpoint(request.method, url.pathname, identifier)` and the
   20 hardcoded numbers disappear into the one map.
3. Reconcile the tier question on purpose: either wire `checkTenant` into the
   `hooks.server.ts` global gate, or mark `TierRateLimits` as not-yet-enforced
   so nobody reads it as a guarantee.
4. Delete `stores/d1.ts` or give it the one consumer the spec names (Heartwood).

---

## 2. The second map — `libs/engine/src/lib/server/rate-limits/`

**What it is.** A self-described `@deprecated` barrel "compatibility shim — all real
logic lives in `threshold/`". It is honest about most of itself: config and abuse are
re-exports. Two files are **not** shims.

**Production importers: one.** `apps/aspen/src/routes/api/export/+server.ts` — the
dead v2 export route that #1882 wants deleted. The rest are integration tests.

**The drift, measured.** `config.ts` here defines its own `ENDPOINT_RATE_LIMITS`
(13 keys) next to the real map (37 keys). Where they overlap, they disagree:

| key | `platform/threshold` | `server/rate-limits` | factor |
| --- | --- | --- | --- |
| `auth/token` | 20 / 60s | **10** / 60s | 2× |
| `upload/image` | 200 / 3600s | **20** / 3600s | **10×** |
| `auth/verify` | 100 / 60s | absent | — |
| `POST:/api/images` | `upload/image` | — | key differs |
| `POST:/api/images/upload` | `upload/image` | absent | — |

Both `config.test.ts` files pass. The larger map's test pins `auth/token` at **20**
(*"bumped from 10"*); the smaller map's test only asserts `auth/token < default`.
Two green suites, two answers, no test that asks them to agree.

**The duplicate nobody flagged.** `abuse.ts` exists twice — 160 and 209 lines —
as the same logic, differing by tabs-vs-spaces and comment density. Same five exports,
same KV keys (`abuse:${userId}`), same graduated-ban thresholds. Two implementations
of one behaviour, both live via different barrels.

**Sketch.**

1. Delete `config.ts` here and re-export `TIER_RATE_LIMITS` / `getTierLimit` from
   the tier definitions. There is no reason for a second map to exist.
2. Collapse `abuse.ts` to a re-export. Behaviour is identical, so this is a delete,
   not a merge.
3. After #1882 removes the v2 export route, `server/rate-limits/` has **zero**
   production importers. Then the whole directory is a deprecation notice with
   nothing behind it.

---

## 3. Storage — `services/durable-objects/src/ThresholdDO.ts`

**What it is.** The good part. 207 lines on `LoomDO`, one SQLite table, one atomic
statement:

```sql
INSERT INTO rate_limits (key, count, window_start, window_seconds)
VALUES (?, 1, ?, ?)
ON CONFLICT(key) DO UPDATE SET
  count = CASE WHEN window_start + window_seconds < ? THEN 1 ELSE count + 1 END,
  window_start = CASE WHEN window_start + window_seconds < ? THEN excluded.window_start ELSE window_start END,
  window_seconds = excluded.window_seconds
RETURNING count, window_start, window_seconds
```

Single-writer, no read-modify-write race, zero network hops. The KV store
(`stores/kv.ts`) documents its own undercount honestly; the DO does not have that
problem. This is the backend to standardise on.

**Two things it does not do.**

- **`window_seconds` is overwritten mid-window.** The `CASE` guards test the *old*
  `window_seconds`; `window_seconds = excluded.window_seconds` then assigns the new
  one. And `resetAt = windowStart + windowSeconds` mixes the old `window_start` with
  the new `window_seconds`. So retuning a limit's window while a bucket is live gives
  that bucket a reset time computed from two different configs — possibly in the past
  (the limit stops counting) or far in the future (it sticks). Limits are tuned by
  editing source, so this happens exactly when someone is debugging.
- **`GET /health` cannot enumerate.** It returns `{ status, counters, uptimeMs }` —
  a count, not a list. The operator hatch needs an exact key string and there is no
  route that will tell you what the keys are.

**Sketch.**

1. Treat a window change as a reset: `window_seconds` joins the "is this expired"
   test instead of being assigned blind, or the key gets a config-version component.
2. Add `GET /keys` (operator-gated) returning `{ key, count, windowStart, windowSeconds }`.
   That single route turns the reset hatch from a research task into a request.

---

## 4. Bindings — who can even reach a backend

| app / worker | `THRESHOLD` | `CACHE_KV` | effective backend |
| --- | --- | --- | --- |
| `apps/aspen` (+ `env.beta`) | ✅ | ✅ | DO when `identifier`, else KV |
| `libs/engine` (dev) | ✅ | ✅ | as configured |
| `services/heartwood` | ❌ | ❌ | **neither — its own D1 helper** |
| `apps/plant` | ❌ | ❌ (has `KV`, unbound to `CACHE_KV`) | **none** |

**The `plant` hole.** `apps/plant/src/routes/api/verify/turnstile/+server.ts:20`:

```ts
const threshold = createThreshold(turnstileEnv(platform) as never);
if (threshold) { /* … limit 10 / 60s … */ }
```

`turnstileEnv()` returns `platform?.env ?? {}`. `createThreshold` looks for `THRESHOLD`,
then `CACHE_KV`. Plant's `wrangler.toml` binds KV as **`KV`** — a third name that
`factory.ts` does not know. So `threshold` is `null`, the `if` never runs, and the
Turnstile endpoint — the one that *spends a Cloudflare API request per call* — is
unlimited in production. The `as never` cast is what stopped TypeScript from asking.

**Heartwood is its own fourth implementation.** `services/heartwood/src/middleware/rateLimit.ts`
calls `checkRateLimit(c.env.DB, …)` against D1, with limits from
`utils/constants.ts` (`RATE_LIMIT_TOKEN_PER_CLIENT = 20`, `RATE_LIMIT_VERIFY_PER_CLIENT = 100`, …)
— values that match `platform/threshold/config.ts` exactly, because the map was derived
from them. The auth service therefore enforces the same numbers through a completely
different mechanism, and the map is a copy that can only drift away from its origin.

**Sketch.**

1. Bind plant's KV as `CACHE_KV` (one-line wrangler change) and delete the `as never`.
   Better: add a startup assertion in `factory.ts` — an env that has *any* KV namespace
   but not `CACHE_KV` is almost certainly this mistake.
2. Decide Heartwood's relationship to Threshold. Either it imports the store and keeps
   D1 (credible — it owns the `rate_limits` table), or it keeps its constants and
   `platform/threshold/config.ts` stops pretending to describe it.

---

## 5. The 30 call sites

The full drive. `bkd` is the resolved backend; **bold** rows are limits that exist
nowhere in any config map.

| call site | bkd | key | limit / window | in config? |
| --- | --- | --- | --- | --- |
| `hooks.server.ts` (global API gate) | DO | `api:write` / `api:read` | 30 / 120 per 60s | inline |
| `aspen/api/export/start` | DO | `export-zip:<tenantId>` | config `export/zip-start` | ✅ **3/day** |
| `aspen/api/export` (v2, dead) | DO | `export:<tenantId>` | config `export/data` | ✅ 10/hr |
| `aspen/auth/callback` | KV | `auth/callback:<ip>` | config `auth/callback`, closed | ✅ |
| `aspen/arbor/settings/links` | DO | `links/create:<userId>` | config `links/create` | ✅ |
| `upgrades/{tend,cultivate,growth}` | KV | `tend:` `cultivate:` `growth:` | local constants | ❌ local |
| `aspen/api/trace` | KV | `trace/submit:<ipHash>` | `TRACE_RATE_LIMIT` | ❌ local |
| **`aspen/api/blooms`** | DO | `posts/create:<userId>` | **30 / 3600** | config says **10** |
| **`aspen/api/reeds/[slug]`** | DO | `comments/create:<userId>` | **60 / 3600** | config: 20 / 300 |
| **`aspen/api/lumen/transcribe`** | DO | `ai/transcribe:<userId>` | **20 / 86400** | config: `lumen/transcribe` 30 / **60** |
| **`aspen/api/images/upload`** | DO | `upload/burst:<userId>` | **20 / 300** | key absent; `upload/image` is 200/3600 |
| **`aspen/api/images/delete`** | DO | `images/delete:<userId>` | **50 / 3600** | key absent |
| **`aspen/api/images/delete-batch`** | DO | `images/delete-batch:<userId>` | **10 / 3600** | key absent |
| **`aspen/api/images/analyze`** | DO | `ai/analyze:<userId>` | **20 / 86400** | key absent |
| **`aspen/api/settings/avatar`** | DO | `avatar/upload:<userId>` | **5 / 3600** | key absent |
| **`aspen/api/pages`** | DO | `pages/create:<userId>` | **20 / 3600** | key absent |
| **`aspen/api/friends`** | DO | `friends/add:<userId>` | **30 / 3600** | key absent |
| **`aspen/api/friends/search`** | DO | `friends/search:<userId>` | **30 / 60** | key absent |
| **`aspen/api/blazes`** | DO | `blazes/create:<userId>` | **10 / 3600** | key absent |
| **`aspen/api/subscriptions/[tenantId]`** ×2 | DO | `subscriptions/toggle` | **30 / 3600** | key absent |
| **`aspen/api/curios/timeline/generate`** | DO | `ai/timeline-generate:<userId>` | **500 / 86400** | key absent |
| **`aspen/api/curios/timeline/backfill`** | DO | `ai/timeline-backfill:<userId>` | **5 / 86400** | key absent |
| **`aspen/api/hum/resolve`** | KV | `hum/resolve:<ip>` | **30 / 60** | key absent |
| **`aspen/api/oembed`** | KV | `oembed:<ip>` | **20 / 60** | key absent |
| **`aspen/api/verify/turnstile`** | KV | `turnstile:<ip>` | **10 / 60** | key absent |
| **`aspen/api/git/user/[username]`** | KV | `git/user:<ip>` | **60 / 60** (inline `RATE_LIMIT`) | key absent |
| **`plant/api/verify/turnstile`** | **none** | `turnstile:<ip>` | 10 / 60 — **never runs** | key absent |

**What the drive shows.**

- **20 of 30 hardcode their numbers.** The only row that treats the config map as the
  source of truth is `export/start` — the very limit that stopped Autumn working, at
  3 per day, read faithfully from `export/zip-start`. The mechanism works; almost nobody
  uses it.
- **The drift is not cosmetic.** `lumen/transcribe` is 30-per-minute in config and
  20-per-*day* in the route — the config key describes a limit that does not exist.
  `posts/create` is 10/hour in config and 30/hour in the route that actually creates posts.
- **`/api/verify/turnstile` exists twice**, once per app, with the same number written
  twice, and one of the two never fires (§4).
- **The backend splits by accident of argument, not by design.** `oembed`, `hum/resolve`,
  `git/user` and both turnstile routes are KV because their author passed no
  `identifier`; everything per-user is DO. KV is eventually consistent, so those four
  are advisory limits, and nothing in the code says so.

**Sketch.** Every row above should end in a config key. New keys needed:
`pages/create`, `friends/add`, `friends/search`, `blazes/create`, `avatar/upload`,
`images/delete`, `images/delete-batch`, `ai/analyze`, `ai/timeline-generate`,
`ai/timeline-backfill`, `subscriptions/toggle`, `hum/resolve`, `oembed`, `verify/turnstile`,
`export/zip-start` (exists), plus three `upgrades/*` and `trace/submit` (exist, but as
local constants).

---

## 6. The docs — `docs/patterns/threshold-pattern.md`

944 lines. It describes a **four-layer** architecture:

| layer | per the doc | in the code |
| --- | --- | --- |
| 1. Cloudflare edge / WAF | rate limiting rules in `terraform/rate_limiting.tf` | **no `terraform/` directory exists** |
| 2. Tenant (`TenantDO`) | tier limits enforced in TenantDO | **`TenantDO.ts` has no rate limiting at all** |
| 3. User (`SessionDO`) | login-attempt tracking | ✅ `SessionDO.ts` does hold a `rate_limits` table for `'login'` |
| 4. Endpoint | `ENDPOINT_RATE_LIMITS` + middleware | the map exists; the middleware path is uncalled (§1) |

Two of four layers are fiction. Layer 3 is real but per-table and narrow. Layer 4's
described mechanism is the unused one. A reader who trusts this document will believe
Grove has edge rate limiting and per-tier throttling. It has neither.

**Sketch.** Cut it to what exists — DO/D1/KV stores, the one map, the reset hatch — and
move the aspirational layers to a "not built" section. The document should be shorter
than the code it describes.

---

## 7. The operator hatch

`services/durable-objects/src/index.ts:152` — `POST /threshold/reset`, guarded by
`OPS_ADMIN_KEY` via a SHA-256 constant-time compare. That part is careful and correct.

```
POST /threshold/reset
Authorization: Bearer <OPS_ADMIN_KEY>
{ "identifier": "<value passed to createThreshold({ identifier })>",
  "key": "<the exact rate-limit key>" }
```

**Why it did not save the evening.** To use it you must already know two different
strings that appear nowhere together:

- `identifier` — the DO partition: `locals.user?.id`, **or** `access.userId`, **or** an IP.
- `key` — built by hand at the call site: `export-zip:${tenantId}` — a *tenant* id,
  inside a *user*-partitioned DO.

So recovering from one blocked export means reading the route source to learn both the
partition and the string. And **KV-backed limits have no reset at all** — the ten KV
rows in §5 can only be cleared by deleting a key from the Cloudflare dashboard.

**Sketch.**

1. Add `GET /keys?identifier=…` on the DO (see §3) so the key can be read, not guessed.
2. Add a KV equivalent to `/threshold/reset`, or an operator route that deletes
   `threshold:*` for a given identifier.
3. Write it into `AGENTS.md`/`docs/` under "when a Wanderer says they are blocked",
   next to the DO paths. The current documentation of it lives in a docstring at
   line 152 of a 900-line worker entry — findable only if you already suspect it exists.

---

## Bonus stop — the tier limits are defined twice

`libs/engine/src/lib/platform/config/tiers/definitions.ts` holds `rateLimits` for all
five tiers. `services/durable-objects/src/tiers.ts` holds **a verbatim copy of the same
five blocks** — same numbers, same categories, same windows — while `index.ts` imports
`TIERS` from the engine anyway. Two homes, one truth today, nothing keeping them equal.

Combined with §1 (no `checkTier` caller), the situation is: tier rate limits are
defined twice, enforced zero times, and the two definitions are already one edit apart.

---

## Expedition Summary

### By the numbers

| Metric | Count |
| --- | --- |
| Stops | 7 (+1 bonus) |
| Thriving 🟢 | 1 |
| Growing 🟡 | 2 |
| Wilting 🟠 | 4 |
| Barren 🔴 | 1 (docs layer 1–2) |
| Production call sites observed | 30 |
| Hardcoded limits | 20 |
| Config-driven limits | 3 |
| Dead core methods | 3 of 3 (`checkEndpoint`, `checkTier`, `checkTenant`) |
| Silently disabled limits | 1 (`plant` turnstile) |
| Duplicate config maps | 2 |
| Duplicate abuse implementations | 2 |
| Duplicate tier definitions | 2 |

### Recommended trek order

1. **Bind plant's KV as `CACHE_KV`, remove `as never`** — one line, closes a live
   hole. (§4)
2. **Delete `server/rate-limits/config.ts`'s map and its `abuse.ts`** — pure subtraction,
   removes the drift and the duplicate. Unblocked by nothing. (§2)
3. **Add `GET /keys` to ThresholdDO and document the reset hatch** — makes #1886's
   motivating pain ("I couldn't verify what we'd shipped") go away without touching a
   single limit. (§3, §7)
4. **Fix the `window_seconds` mutation** — small, and it bites precisely during tuning. (§3)
5. **Move the 20 hardcoded numbers into keys, one surface at a time** — auth, uploads,
   AI, writes. This is the real work and should be its own issue per surface. (§5)
6. **Decide `checkEndpoint` vs explicit keys**, then either adopt the routing table or
   delete it, `ENDPOINT_MAP`, and `stores/d1.ts`. (§1)
7. **Rewrite the pattern doc to match** — last, because it should describe the outcome. (§6)

### Cross-cutting themes

- **The mechanism is fine; adoption is zero.** Nothing here is architecturally broken.
  The map, the store interface, the DO atomicity, the operator auth are all good work.
  What is missing is that 20 of 30 call sites route around it.
- **Silence is the failure mode.** Every significant hole here is a limit that quietly
  did nothing: a `null` threshold behind an `if`, a `failMode` default of `open`, a
  config key no route reads, a `never` cast. The one loud failure (a 3/day export cap)
  was correct behaviour from the only site that reads the map.
- **Data Primacy is violated in four places at once** — two endpoint maps, two abuse
  modules, two tier definitions, and 20 numbers inline. `AGENT.md` names "rate limit
  definitions only in Threshold config" as a rule; the code disagrees 20 times.

### Still open, deliberately

- **Whether `export/zip-start` should be 3/day.** Autumn hit it while *verifying a fix*.
  A Wanderer migrating away may reasonably want several in an afternoon. 3/day is
  defensible as an anti-abuse cap and indefensible as a migration path — that is a
  product decision, not a sweep decision.
- **Whether Heartwood should move onto `ThresholdD1Store`.** It owns the table and the
  constants already; the store exists and is unreachable. One decision, two files.
