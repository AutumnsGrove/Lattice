---
title: "Loom Developer Guide"
description: "How to build, deploy, and debug Durable Objects in the Grove monorepo."
category: guides
guideCategory: infrastructure
lastUpdated: "2026-03-12"
aliases: []
tags:
  - loom
  - durable-objects
  - cloudflare-workers
  - deploy
---

# Loom Developer Guide

How to build, deploy, and debug Durable Objects in the Grove monorepo.

## How Loom Works

Loom is Grove's Durable Object SDK. It provides a base class (`LoomDO`) that every DO in the platform extends. The base class handles the boilerplate that every DO needs: structured logging, route matching, alarm scheduling, WebSocket management, SQL helpers, and error responses.

All DO classes live in `services/durable-objects/src/` and are hosted by a single Cloudflare Worker called `grove-durable-objects`. Other services (Aspen, Reverie and the rest) reference these DOs through durable-object bindings whose `worker` is `"grove-durable-objects"`, declared in their own `cloudflare.config.ts`.

The SDK itself lives in `libs/loom/` (package `@autumnsgrove/loom`, source-only — no build step) and exposes four subpaths:

| Import Path | Purpose |
|---|---|
| `@autumnsgrove/loom` | Core: `LoomDO`, types, router, storage helpers |
| `@autumnsgrove/loom/sveltekit` | SvelteKit adapter: `getLoomDO`, `loomFetch`, `loomFetchJson` |
| `@autumnsgrove/loom/worker` | Worker adapter: `getWorkerDO`, `loomFetchJson` |
| `@autumnsgrove/loom/testing` | Mock factories: `createMockDOState`, `createMockD1`, `createMockR2` |

### What LoomDO gives you

When you extend `LoomDO`, your subclass gets these utilities on `this`:

- `this.log` -- Structured logger, auto-tagged with DO name and instance ID
- `this.alarms` -- Deduplicating alarm scheduler (`ensureScheduled`, `schedule`, `cancel`)
- `this.sockets` -- WebSocket lifecycle management with broadcast and cleanup
- `this.locks` -- Named promise dedup (prevents concurrent execution of the same operation)
- `this.sql` -- Safe SQL wrappers (`queryOne`, `queryAll`, `exec`) around DO SQLite
- `this.store` -- JSON key-value store backed by DO SQLite
- `this.emit()` -- Send messages to Cloudflare Queues
- `this.workflow()` -- Create Cloudflare Workflow instances

The base class also handles `fetch()` routing (declarative path+method matching), `alarm()` dispatch, and WebSocket lifecycle methods. You define routes, the base class matches them.

### Gen1 vs Gen2 DOs

There are two initialization strategies, controlled by `blockOnInit` in your `config()`:

- **Gen1 (blockOnInit: true, the default):** Schema DDL runs inside `blockConcurrencyWhile` during construction. The DO is ready before the first request. Used by PostContentDO, PostMetaDO, TenantDO.
- **Gen2 (blockOnInit: false):** Lazy init on first `fetch()`. Useful for DOs that may never receive a request, or that need non-blocking startup. Used by ThresholdDO, ExportDO, TriageDO, ChatDO.

## How to Add a New Durable Object

### 1. Write the DO class

Create a new file in `services/durable-objects/src/`. Here is a minimal example:

```typescript
import {
  LoomDO,
  type LoomRoute,
  type LoomConfig,
  type LoomRequestContext,
} from "@autumnsgrove/lattice/loom";

interface MyState {
  counter: number;
}

interface MyEnv extends Record<string, unknown> {
  DB: D1Database;
}

export class MyNewDO extends LoomDO<MyState, MyEnv> {
  config(): LoomConfig {
    return { name: "MyNewDO" };
  }

  protected schema(): string {
    return `
      CREATE TABLE IF NOT EXISTS counters (
        key TEXT PRIMARY KEY,
        value INTEGER NOT NULL
      )
    `;
  }

  protected async loadState(): Promise<MyState | null> {
    const row = this.sql.queryOne<{ value: number }>(
      "SELECT value FROM counters WHERE key = 'main'"
    );
    return row ? { counter: row.value } : { counter: 0 };
  }

  routes(): LoomRoute[] {
    return [
      { method: "GET", path: "/count", handler: () => this.getCount() },
      { method: "POST", path: "/increment", handler: () => this.increment() },
    ];
  }

  private getCount(): Response {
    return Response.json({ count: this.state_data?.counter ?? 0 });
  }

  private async increment(): Promise<Response> {
    const next = (this.state_data?.counter ?? 0) + 1;
    this.sql.exec(
      "INSERT OR REPLACE INTO counters (key, value) VALUES ('main', ?)",
      next
    );
    if (this.state_data) this.state_data.counter = next;
    return Response.json({ count: next });
  }
}
```

Two methods are required: `config()` returns a name (and optionally `blockOnInit` / `hibernation`), and `routes()` returns your route table. The `schema()` and `loadState()` overrides are optional.

### 2. Export from the worker entrypoint

Open `services/durable-objects/src/index.ts` and add the export:

```typescript
export { MyNewDO } from "./MyNewDO.js";
```

Cloudflare needs the class to be a top-level export of the worker's `main` entrypoint to instantiate it. Also add the class name to the `classes` array in the health check response so monitoring picks it up.

### 3. Declare the DO in `services/durable-objects/cloudflare.config.ts`

Every DO class is declared twice there: once as an export (what Cloudflare runs) and once as a binding for the worker's own use:

```typescript
exports: {
  MyNewDO: exports.durableObject({ storage: "sqlite" }),
},
env: {
  MY_NEW: bindings.durableObject({
    worker: "grove-durable-objects",
    exportName: "MyNewDO",
  }),
},
```

The export key must match the class name exported from `src/index.ts` exactly.

### 4. Storage comes from the export

Each live class is declared with `exports.durableObject({ storage: "sqlite" })` — there are no `[[migrations]]` blocks to add, and you must not re-add one: the migration history was reset in 2026, the classes already exist in the account, and re-applying `v1` breaks deploys (see AGENT.md → "Local durable objects").

### 5. Add bindings in consuming services

Any worker or app that needs to call your DO declares it in its own `cloudflare.config.ts`:

```typescript
MY_NEW: bindings.durableObject({
  worker: "grove-durable-objects",
  exportName: "MyNewDO",
}),
```

`worker` tells Cloudflare to look for the class in the `grove-durable-objects` worker, not the current one. Without it, Cloudflare expects the class to be exported from the current worker and the deploy fails. Aspen declares the DO bindings it uses the same way (`apps/aspen/cloudflare.config.ts`).

### 6. Add extra bindings if your DO needs them

If your DO accesses D1, R2, KV, AI, or service bindings, add those to the same `cloudflare.config.ts` `worker.env`. The DO worker has its own binding namespace, separate from any app's. Check the existing bindings in that file for examples (DB, IMAGES, EXPORTS_BUCKET, KV, ZEPHYR).

### 7. Rebuild the engine if you touched engine source

`@autumnsgrove/loom` is source-only, but the DO worker also imports `@autumnsgrove/lattice`, which resolves to `libs/engine/dist`. If you changed anything under `libs/engine/`, rebuild:

```bash
cd libs/engine && pnpm run package
```

The deploy CI workflow does this automatically (`needs-engine: true` in the workflow).

## How the Deploy Pipeline Works

### CI trigger

The GitHub Actions workflow at `.github/workflows/deploy-durable-objects.yml` triggers on pushes to `main` that touch:

- `services/durable-objects/**`
- `libs/loom/**`
- `libs/engine/**`

It can also be triggered manually via `workflow_dispatch`.

### What the workflow does

1. Builds the engine (`svelte-package`), producing `dist/`
2. Runs `tsc --noEmit` in the DO worker directory (type checking)
3. Builds and deploys with `cf build` + `cf deploy --prebuilt` via `_deploy-worker.yml`

### The service binding chain

```
User Request
    |
    v
Apps (e.g. apps/aspen/cloudflare.config.ts)
    |  bindings.durableObject({ worker: "grove-durable-objects", exportName })
    v
grove-durable-objects Worker (services/durable-objects/cloudflare.config.ts)
    |  hosts all 9 DO classes in `exports`
    v
TenantDO / PostContentDO / ChatDO / ThresholdDO / ...
```

Other workers (Reverie, Warden, and the rest) follow the same pattern: they declare a `bindings.durableObject()` with `worker: "grove-durable-objects"` pointing at the DO they need.

### Calling a DO from SvelteKit

```typescript
import { getLoomDO, loomFetch } from "@autumnsgrove/loom/sveltekit";

// In a +page.server.ts or +server.ts — the binding name, then the DO's id name:
const stub = getLoomDO("POST_CONTENT", `content:${tenantId}:${slug}`);
const response = await loomFetch(stub, "/content", "GET");
```

### Calling a DO from a Worker

```typescript
import { getWorkerDO, loomFetchJson } from "@autumnsgrove/loom/worker";

const stub = getWorkerDO(env.THRESHOLD, `threshold:${userId}`);
const result = await loomFetchJson<ThresholdResult>(stub, "/check", "POST", {
  key: "api",
  limit: 100,
  windowSeconds: 60,
});
```

## Why Things Break

### "DO binding not found"

The binding is missing from the consuming app's `cloudflare.config.ts`. You added the DO class and exported it from the worker, but forgot step 5 (adding a `bindings.durableObject()` with `worker: "grove-durable-objects"`).

### "Class not found" errors on deploy

The `exportName` in the consuming `cloudflare.config.ts`, the export key in the DO worker's config, and the class exported from `src/index.ts` must all be identical, including casing.

### Init failures (GROVE-LOOM-001)

The `schema()` DDL is failing. The usual cause is a syntax error in the SQL — check the DO's `schema()` first.

### Stale types after changing the SDK

The DO worker imports `@autumnsgrove/lattice`, which resolves to `libs/engine/dist`. If you edit files under `libs/engine/` and then run type checks on the DO worker, you will see stale types until you rebuild. Run `cd libs/engine && pnpm run package` first. (`@autumnsgrove/loom` is source-only — no rebuild needed.)

### Alarm not firing

Check that you called `this.alarms.ensureScheduled(ms)` or `this.alarms.schedule(ms)`. The difference: `ensureScheduled` is a no-op if an alarm is already pending (dedup), while `schedule` always overwrites. If your alarm logic uses `ensureScheduled` and there is already a pending alarm from a previous cycle, your new alarm will be ignored.

### WebSocket upgrade returns 500

For DOs using hibernation-aware WebSockets (`hibernation: true` in config), the WebSocket upgrade must go through `this.sockets.accept()`, which calls `state.acceptWebSocket()` internally. If you try to use the regular `server.accept()` pattern with hibernation enabled, or vice versa, the connection will fail.

### Queue emit fails (GROVE-LOOM-071)

`this.emit()` was called but the queue binding doesn't exist in `services/durable-objects/cloudflare.config.ts`. Add a `FEED_QUEUE: bindings.queue({ name: ... })` entry (and a `triggers.queue` consumer if you want the DO to consume it).

### DO works locally but fails in production

The DO worker has its own env bindings, separate from any app. If your DO reads from D1 or R2, those bindings must be declared in `services/durable-objects/cloudflare.config.ts`. An app's bindings do not carry over to the DO worker.

## Key Files

### Loom SDK (`libs/loom/`, published as `@autumnsgrove/loom`)

| File | What it does |
|---|---|
| `base.ts` | `LoomDO` abstract class. Constructor, fetch routing, alarm dispatch, init lifecycle. |
| `types.ts` | All public interfaces: `LoomConfig`, `LoomRoute`, `LoomRequestContext`, `LoomQueueMessage`. |
| `router.ts` | Path+method matching with `:param` support. ~30 lines of matching logic. |
| `storage.ts` | `SqlHelper` (queryOne/queryAll/exec wrappers), `JsonStore` (KV on SQLite), `safeJsonParse`. |
| `alarm.ts` | `AlarmScheduler` with `ensureScheduled` (dedup) and `schedule` (force). |
| `websocket.ts` | `WebSocketManager` with accept, broadcast, cleanup. Supports regular and hibernation modes. |
| `logger.ts` | `LoomLogger` emitting structured JSON tagged with DO name and ID. |
| `lock.ts` | `PromiseLockMap` for named promise dedup. |
| `factory.ts` | `getLoomStub`, `loomFetch`, `loomFetchJson` for getting DO stubs and making calls. |
| `errors.ts` | `LOOM_ERRORS` catalog (GROVE-LOOM-001 through GROVE-LOOM-080), `LoomResponse` helpers. |
| `test-utils.ts` | Mock factories for `DurableObjectState`, `D1Database`, `R2Bucket`. |
| `index.ts` | Barrel export. |
| `adapters/sveltekit.ts` | `getLoomDO`, `fetchLoomJson` for SvelteKit server code. |
| `adapters/worker.ts` | `getWorkerDO`, `workerFetchJson` for Hono/Worker contexts. |

### DO Worker (`services/durable-objects/`)

| File | What it does |
|---|---|
| `src/index.ts` | Worker entrypoint. Exports all DO classes, provides `/health` endpoint. |
| `cloudflare.config.ts` | DO exports, bindings, triggers, external resource bindings (D1, R2, KV, services). |
| `package.json` | Dependencies: `@autumnsgrove/lattice` workspace link, `fflate` for zip. |
| `tsconfig.json` | TypeScript config with `@cloudflare/workers-types`. |

### DO Implementations (`services/durable-objects/src/`)

| Class | ID Pattern | Purpose | Init |
|---|---|---|---|
| `TenantDO` | `tenant:{subdomain}` | Config caching, draft sync, analytics buffering | Gen1 |
| `PostMetaDO` | `post:{tenantId}:{slug}` | Reactions, views, real-time presence | Gen1 |
| `PostContentDO` | `content:{tenantId}:{slug}` | Cached rendered HTML, markdown, metadata | Gen1 |
| `SentinelDO` | `sentinel:{testId}` | Stress test coordination, WebSocket updates | Gen2 |
| `ExportDO` | `export:{tenantId}:{exportId}` | Multi-phase zip assembly (alarm-driven state machine) | Gen2 |
| `TriageDO` | `triage:{tenantId}` | Email triage processing, digest scheduling | Gen2 |
| `ThresholdDO` | `threshold:{identifier}` | Per-identifier rate limiting | Gen2 |
| `ChatDO` | `chat:{minTenant}:{maxTenant}` | 1:1 DM messaging, hibernation-aware WebSockets | Gen2 |

### Deploy and Config

| File | What it does |
|---|---|
| `.github/workflows/deploy-durable-objects.yml` | CI deploy on push to main (path-filtered). |
| `apps/aspen/cloudflare.config.ts` | Aspen's DO bindings (all name `worker: "grove-durable-objects"`). |

## Quick Checklist: Adding a New DO

1. [ ] Create `services/durable-objects/src/MyNewDO.ts` extending `LoomDO`
2. [ ] Implement `config()` and `routes()` (required), `schema()` and `loadState()` (if needed)
3. [ ] Export from `services/durable-objects/src/index.ts`
4. [ ] Add class name to the health check `classes` array in `src/index.ts`
5. [ ] Add the class to `exports` in `services/durable-objects/cloudflare.config.ts` (`exports.durableObject({ storage: "sqlite" })`)
6. [ ] Add the binding to `worker.env` in the same file (`bindings.durableObject({ worker: "grove-durable-objects", exportName: "MyNewDO" })`)
7. [ ] Add any extra resource bindings (D1, R2, KV) the DO needs to the same `worker.env`
8. [ ] Add the same `bindings.durableObject()` entry to every consuming service's `cloudflare.config.ts`
9. [ ] Rebuild the engine if you changed engine files: `cd libs/engine && pnpm run package`
10. [ ] Run `pnpm check` in `services/durable-objects/` to catch type errors before deploy
11. [ ] Deploy: push to main (path-filtered CI) or `workflow_dispatch`
