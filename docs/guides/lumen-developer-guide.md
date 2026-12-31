---
title: "Lumen Developer Guide"
description: "Unified AI gateway handling provider routing, fallback chains, and usage tracking."
category: guides
guideCategory: operations
lastUpdated: "2026-03-12"
aliases: []
tags:
  - lumen
  - ai-integration
  - openrouter
  - tool-calling
  - songbird
---

# Lumen Developer Guide

Lumen is Grove's unified AI gateway. Every AI request in the platform, whether it's Wisp generating text, Thorn moderating content, or Reverie interpreting natural language configuration, flows through Lumen. It handles provider routing, fallback chains, quota enforcement, PII scrubbing, and usage tracking in one place.

This guide covers how to work with Lumen day-to-day: making requests, adding new tasks, using tool calling, and debugging failures.

## How Lumen Works

Lumen sits between your application code and AI providers (OpenRouter, Cloudflare Workers AI). You describe _what_ you need done (a task like `"generation"` or `"moderation"`), and Lumen picks the right model and provider for that task.

The request pipeline runs in this order:

1. **Validate and preprocess** the request (input validation, PII scrubbing)
2. **Check quota** against the tenant's tier limits
3. **Run Songbird** prompt injection protection (if enabled)
4. **Route** the task to a provider and model based on the task registry
5. **Execute** the request, falling back through the chain if the primary fails
6. **Normalize** the response and record usage

### Three Client Modes

Lumen supports three deployment modes, auto-detected by `createLumenClientAuto()`:

| Mode | When it's used | How it connects |
|------|---------------|----------------|
| Service binding | Worker-to-worker (e.g., Reverie calling Lumen) | `env.LUMEN` fetcher binding, zero-latency internal networking |
| HTTP remote | External callers, CLI, agents | `LUMEN_URL` + `LUMEN_API_KEY` over HTTPS |
| In-process | Engine routes, same-process calls | Direct `OPENROUTER_API_KEY` + `AI` + `DB` bindings |

The factory function in `factory.ts` checks for these in priority order. Most of the time you use `createLumenClientAuto(env)` and let it figure it out.

```typescript
import { createLumenClientAuto } from "@autumnsgrove/lattice/lumen";

const lumen = createLumenClientAuto(env); // env from "cloudflare:workers"

const result = await lumen.run({
  task: "generation",
  input: "Write a haiku about aspen trees",
  tenant: "tenant_123",
}, "seedling");
```

---

## Making Requests

### Text Generation / Chat / Summary

All text-based tasks use `lumen.run()`. The `task` field determines which model and settings are used.

```typescript
const response = await lumen.run({
  task: "generation",
  input: "Summarize this article in three sentences",
  tenant: tenantId,
  options: {
    maxTokens: 1024,
    temperature: 0.5,
  },
}, tier);
```

The `input` field accepts either a plain string or an array of `LumenMessage` objects for multi-turn conversations:

```typescript
const response = await lumen.run({
  task: "chat",
  input: [
    { role: "system", content: "You are a helpful writing assistant." },
    { role: "user", content: "Help me rewrite this paragraph." },
  ],
  tenant: tenantId,
}, tier);
```

### Streaming

Use `lumen.stream()` for streaming responses. It returns an async generator:

```typescript
for await (const chunk of lumen.stream({
  task: "chat",
  input: messages,
  tenant: tenantId,
}, tier)) {
  process.stdout.write(chunk.content);
  if (chunk.done) {
    console.log("Usage:", chunk.usage);
  }
}
```

Streaming is only available through the OpenRouter provider.

### Embeddings

```typescript
const result = await lumen.embed({
  input: "Text to embed",
  tenant: tenantId,
}, tier);
// result.embeddings is number[][]
```

### Moderation

```typescript
const result = await lumen.moderate({
  content: userSubmittedContent,
  tenant: tenantId,
}, tier);
// result.safe, result.categories, result.confidence
```

### Transcription

```typescript
const result = await lumen.transcribe({
  audio: audioUint8Array,
  tenant: tenantId,
  options: { mode: "draft" }, // or "raw" for 1:1 transcription
}, tier);
```

Draft mode runs two inference steps: Whisper transcription followed by LLM structuring. It costs two quota units.

---

## Songbird Prompt Injection Defense

Songbird is a three-layer defense system that automatically protects all Lumen requests against prompt injection attacks. Every user input passes through fast detectors before reaching the model. If any layer fails, the request is rejected immediately. Songbird runs as step 3 of the Lumen pipeline, after preprocessing and quota checks, and before the request reaches any provider.

The three layers are:

**Canary** (detection layer) runs a fast tripwire check. It asks the model to respond with exactly "SAFE" or "UNSAFE" based on whether the input tries to override instructions. If you see "HACKED" or anything else, the canary fails and the request stops immediately. Cost: ~$0.0001, latency ~50ms.

**Kestrel** (validation layer) performs semantic analysis. It checks whether the input matches expected patterns for the task context and cross-references against policies. For example, a chat task expects conversational messages, not system manipulation attempts. Kestrel responds with JSON: `{valid, confidence, reason}`. Cost: ~$0.0003, latency ~100ms.

**Robin** (execution layer) is the actual production inference. It only runs after Canary and Kestrel have verified the input is safe. If either protection layer fails, Robin never executes and the request is rejected with a generic error.

Total protection cost is ~$0.0004 per request. This translates to $0.40 per 1,000 requests or $4 per 10,000 requests. Cheap insurance against compromised responses.

### Which Tasks Activate Songbird

Songbird is enabled by default for all text-based tasks that process user input: `generation`, `chat`, `summary`, `code`, `image`, `reverie`, and `reverie-compose`. The `moderation` and `embedding` tasks skip Songbird because they are already safety or utility layers themselves and don't need injection protection.

Each task has task-specific `KestrelContext` configurations that define what legitimate input looks like. The `chat` task context expects conversational messages and rejects system manipulation attempts. The `reverie` context expects visual configuration requests and rejects code injection attempts. These contexts are defined in `libs/engine/src/lib/lumen/songbird.ts` and can be overridden per request.

### Configuration and Disabling

To customize or disable Songbird for a specific request, pass `SongbirdOptions` in the request:

```typescript
const response = await lumen.run({
  task: "generation",
  input: "Write a poem about aspens",
  tenant: tenantId,
  options: {
    songbird: {
      skipCanary: false,           // Set true to skip just the Canary layer
      context: customKestrelConfig, // Override default Kestrel context
      confidenceThreshold: 0.85,    // Raise or lower confidence bar (default 0.85)
    },
  },
}, tier);
```

Most of the time you should not need to customize these settings. If your application has unusual input patterns that trigger Songbird too aggressively, you can adjust the `confidenceThreshold` to 0.75 to be more permissive. If you're processing purely programmatic input (generated by another system, not user-submitted), you can set `skipCanary: true` to skip that layer only.

### When Songbird Rejects

If either Canary or Kestrel fails, Lumen throws a `SONGBIRD_REJECTED` error. The user sees a generic message like "Your message could not be processed. Please try rephrasing." No details about which layer failed or why. This prevents attackers from learning the defense mechanism.

Log the security event using content hash only, never the actual content. Watch for patterns: if legitimate requests start failing, the Kestrel context may need tuning or the confidence threshold might be too strict. An unexpectedly high rejection rate can indicate either configuration drift or an active attack against your application.

```typescript
try {
  const response = await lumen.run(request, tier);
} catch (err) {
  if (err.code === "SONGBIRD_REJECTED") {
    // Log event without exposing content
    console.error("Songbird rejected input", {
      layer: err.failedLayer, // "canary" or "kestrel"
      reason: err.reason,     // Kestrel reason if available
      tenant: tenantId,
    });
    // Return safe user message
    return { error: "Your message could not be processed. Please try rephrasing." };
  }
}
```

### See Also

For the full technical specification, including implementation details, cost analysis per layer, and context patterns for each feature, read `docs/patterns/songbird-pattern.md`.

---

## The Task and Provider System

### Task Registry

Every task in `LumenTask` maps to a configuration in `TASK_REGISTRY` (defined in `config.ts`). Each entry specifies:

- A primary model and provider
- A fallback chain (tried in order when the primary fails)
- Default `maxTokens` and `temperature`

Here are the current task configurations:

| Task | Primary Model | Primary Provider | Fallback Models |
|------|--------------|-----------------|----------------|
| `generation` | DeepSeek V4.1 Flash | OpenRouter | Qwen3.8 Flash, Llama 3.1 8B |
| `summary` | DeepSeek V4.1 Flash | OpenRouter | Qwen3.8 Flash, Llama 3.1 8B |
| `chat` | DeepSeek V4.1 Flash | OpenRouter | Qwen3.8 Flash, Llama 3.1 8B |
| `code` | DeepSeek V4.1 Flash | OpenRouter | Claude Haiku 5.5, Kimi K2.7 Code |
| `image` | Claude Haiku 5.5 | OpenRouter | Gemma 4 26B, CF Llama 4 Scout |
| `moderation` | GPT-oss Safeguard 20B | OpenRouter | LlamaGuard 4, DeepSeek V4.1 Flash |
| `embedding` | Perplexity Embed V1 0.6B | OpenRouter | BGE-M3 |
| `transcription` | CF Whisper Turbo | Cloudflare AI | CF Whisper, CF Whisper Tiny |

### How Fallback Works

When the primary model/provider fails, `executeWithFallback()` in `router.ts` tries each entry in the fallback chain until one succeeds. If all fail, it throws `AllProvidersFailedError` with details of each attempt.

Two situations disable fallback:

1. **Model override**: When the caller sets `options.model`, they chose a specific model. Silently switching to a different one would be unexpected (especially for BYOK users).
2. **Tool calling**: When `options.tools` is provided, tool schemas are model-specific. Falling back to a different model with the same tool definitions is unpredictable.

In both cases, only the primary model is tried.

### Providers

Lumen currently supports two providers:

**OpenRouter** handles most tasks: generation, chat, summary, code, image, moderation, and embeddings. It's the universal gateway with access to 100+ models. The `OpenRouterProvider` class in `providers/openrouter.ts` implements chat completions, streaming, embeddings, and moderation.

**Cloudflare Workers AI** handles transcription (Whisper) and serves as a last-resort fallback for embeddings and moderation. It runs through the `AI` binding (no HTTP calls), so it stays within the Cloudflare network.

### BYOK (Bring Your Own Key)

Tenants can provide their own OpenRouter API key through `options.tenantApiKey`. The request still flows through Lumen's full pipeline (routing, PII scrubbing, logging, normalization) but bills to the tenant's own account. Set `options.skipQuota: true` for BYOK users since they're paying directly.

**Where the key lives:** one secret per tenant, `openrouter_api_key`, set at Arbor → Settings → AI. Features do not own keys and do not invent names for them; they resolve through `resolveOpenRouterKey()` in `@autumnsgrove/lyra-lumen/secrets`, which asks for `openrouter_api_key` first and the timeline's older `timeline_openrouter_key` second. That is the same order and the same two names Warden's alias chain carries, so a feature that goes through Warden and a feature that reads `tenant_secrets` directly find the same key. When there is none, the failure says so and names Settings — not a provider 401.

---

## Tool Calling

Tool calling lets models return structured function calls instead of (or alongside) text content. The primary consumer is Reverie, which uses tool calls to translate natural language like "make my site feel cozy" into concrete API calls.

### Defining Tools

Pass `LumenToolDefinition` objects in `options.tools`:

```typescript
const tools: LumenToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "set_theme",
      description: "Set the site theme",
      parameters: {
        type: "object",
        properties: {
          themeId: { type: "string", description: "Theme identifier" },
        },
        required: ["themeId"],
      },
    },
  },
];

const response = await lumen.run({
  task: "reverie",
  input: [
    { role: "system", content: "You configure Grove sites..." },
    { role: "user", content: "Make my site feel like a midnight library" },
  ],
  tenant: tenantId,
  options: { tools },
}, tier);
```

### Handling Tool Call Responses

When the model returns tool calls, they appear in `response.toolCalls`. The `content` field may be empty.

```typescript
if (response.toolCalls && response.toolCalls.length > 0) {
  for (const call of response.toolCalls) {
    const args = JSON.parse(call.function.arguments);
    console.log(`Call: ${call.function.name}(${JSON.stringify(args)})`);
    // Execute the function, then build the next message if needed
  }
}
```

Each `LumenToolCall` has this shape:

```typescript
interface LumenToolCall {
  id: string;           // Unique ID from the provider
  type: "function";     // Always "function" for now
  function: {
    name: string;       // Matches a name from the tools you provided
    arguments: string;  // JSON-encoded string, you must parse it
  };
}
```

### Tool Choice

Control how the model uses tools with `options.toolChoice`:

| Value | Behavior |
|-------|----------|
| `"auto"` (default) | Model decides whether to call tools or respond with text |
| `"required"` | Model must call at least one tool |
| `"none"` | Tools are visible to the model for context, but it must respond with text |
| `{ type: "function", function: { name: "set_theme" } }` | Force the model to call a specific tool |

### Important: No Fallback with Tools

When tools are provided, the fallback chain is disabled. Tool schemas are model-specific, so trying the same schema on a different model after failure is unreliable. If the primary model fails with tools, you get an error immediately.

---

## Adding a New AI Task

### Step-by-Step

1. **Add to `LumenTask` union** in `libs/engine/src/lib/lumen/types.ts`:

```typescript
export type LumenTask =
  | "moderation"
  | "generation"
  // ... existing tasks
  | "my-new-task";  // Add here
```

2. **Add task config** in `libs/engine/src/lib/lumen/config.ts`. Add an entry to `TASK_REGISTRY`:

```typescript
"my-new-task": {
  primaryModel: MODELS.DEEPSEEK_V3,
  primaryProvider: "openrouter",
  fallbackChain: [
    { provider: "openrouter", model: MODELS.KIMI_K2 },
    { provider: "openrouter", model: MODELS.LLAMA_70B },
  ],
  defaultMaxTokens: 2048,
  defaultTemperature: 0.7,
  description: "What this task does",
},
```

3. **Add quota limits** in `libs/engine/src/lib/lumen/quota/limits.ts`. Add the task to every tier in `LUMEN_QUOTAS`:

```typescript
wanderer: {
  // ... existing tasks
  "my-new-task": 10,
},
seedling: {
  // ... existing tasks
  "my-new-task": 100,
},
// ... repeat for sapling, oak, evergreen
```

4. **Add to worker validation** in `workers/lumen/src/types.ts`. Add your task to `LumenTaskSchema`:

```typescript
export const LumenTaskSchema = z.enum([
  "generation",
  "chat",
  // ... existing tasks
  "my-new-task",
]);
```

5. **Test it**. Call your new task through the client:

```typescript
const response = await lumen.run({
  task: "my-new-task",
  input: "Test input",
  tenant: "test-tenant",
}, "seedling");
```

### Quick Checklist

- [ ] Added to `LumenTask` type union in `types.ts`
- [ ] Added to `TASK_REGISTRY` in `config.ts` with model, provider, and fallback chain
- [ ] Added quota limits for all five tiers in `quota/limits.ts`
- [ ] Added to `LumenTaskSchema` in `workers/lumen/src/types.ts`
- [ ] Tested through `lumen.run()` with the new task name

---

## The Lumen Worker

The Lumen worker (`workers/lumen/`) is a standalone Cloudflare Worker that exposes Lumen's pipeline over HTTP and service bindings. It uses Hono for routing.

### Routes

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/health` | No | Health check, returns binding status |
| `POST` | `/inference` | Yes | Text inference (generation, chat, summary, code, image) |
| `POST` | `/embed` | Yes | Vector embeddings |
| `POST` | `/moderate` | Yes | Content moderation |
| `POST` | `/transcribe` | Yes | Voice-to-text |

Authentication uses the `X-API-Key` header, validated against `env.LUMEN_API_KEY`.

### Request/Response Envelope

All worker responses follow the same envelope:

```typescript
{
  success: boolean;
  data?: { /* route-specific data */ };
  error?: { code: string; message: string };
  meta?: { task: string; model: string; provider: string; latencyMs: number };
}
```

The `RemoteLumenClient` handles this envelope automatically. It validates all responses through Zod schemas at the trust boundary (the "Rootwork" pattern).

---

## Quota System

Quotas are enforced per tenant, per task, per day (resetting at midnight UTC). Each pricing tier has different limits defined in `quota/limits.ts`.

Example limits for the `seedling` tier:

| Task | Daily Limit |
|------|------------|
| `moderation` | 1,000 |
| `generation` | 100 |
| `embedding` | 500 |
| `chat` | 50 |
| `image` | 10 |
| `transcription` | 100 |

When quota is exceeded, Lumen throws `QuotaExceededError` with the error code `QUOTA_EXCEEDED`. The user-facing message tells them it resets at midnight UTC.

Skip quota enforcement with `options.skipQuota: true` for system operations or BYOK users.

---

## Why Things Break

### Common Failure Modes

**`ALL_PROVIDERS_FAILED`**: Every model in the fallback chain failed. This usually means OpenRouter is having an outage, or the API key is invalid. Check the `attempts` array on the error for per-provider details.

**`QUOTA_EXCEEDED`**: The tenant hit their daily limit for this task type. They can wait until midnight UTC, upgrade their tier, or use BYOK to bypass quotas.

**`PROVIDER_TIMEOUT`**: A model took too long to respond. OpenRouter's default timeout is 60 seconds, Cloudflare AI is 30 seconds. The error is marked `retryable: true`.

**`SONGBIRD_REJECTED`**: The input failed prompt injection detection. Check whether the input legitimately triggers Songbird's heuristics or if the detection threshold needs tuning.

**`PROVIDER_ERROR`**: The upstream provider returned an HTTP error. Check `statusCode` on the error. 5xx errors are retryable, 4xx usually aren't. Common causes: model temporarily unavailable on OpenRouter, malformed input, context length exceeded.

**`DISABLED`**: Lumen is disabled (`enabled: false` in config). This can happen if the feature flag is off.

### Debugging Tips

All Lumen errors extend `LumenError` and include a `code` field, an optional `provider` field, and a `retryable` boolean. The `toUserMessage()` method returns a safe string you can show to users.

```typescript
try {
  const result = await lumen.run(request, tier);
} catch (err) {
  if (err instanceof LumenError) {
    console.error(`Lumen ${err.code}:`, err.message);
    if (err.retryable) {
      // Safe to retry
    }
    // err.toUserMessage() for user-facing text
  }
}
```

When debugging provider failures, check the Lumen worker logs. The worker logs infra events with timing and error details.

---

## Key Files

### Engine Library (`libs/engine/src/lib/lumen/`)

| File | Purpose |
|------|---------|
| `types.ts` | All type definitions: `LumenTask`, `LumenRequest`, `LumenResponse`, tool calling types |
| `config.ts` | `TASK_REGISTRY`, `MODELS`, `MODEL_COSTS`, provider configs |
| `client.ts` | `LumenClient` class, the main in-process entry point |
| `remote.ts` | `RemoteLumenClient`, routes through the Lumen worker via HTTP or service binding |
| `factory.ts` | `createLumenClientAuto()`, tri-mode auto-detection |
| `router.ts` | `routeTask()`, `executeWithFallback()`, fallback chain logic |
| `errors.ts` | `LumenError` hierarchy and error codes |
| `index.ts` | Barrel export for `@autumnsgrove/lattice/lumen` |
| `songbird.ts` | Prompt injection protection (3-layer pipeline) |
| `quota/limits.ts` | Tier-based daily quota definitions |
| `quota/tracker.ts` | D1-backed quota enforcement and usage recording |
| `providers/openrouter.ts` | OpenRouter provider: inference, streaming, embeddings, moderation |
| `providers/cloudflare-ai.ts` | Cloudflare Workers AI provider: embeddings, moderation, transcription |
| `providers/types.ts` | `LumenProvider` interface that all providers implement |
| `pipeline/preprocessor.ts` | Input validation, PII scrubbing |
| `pipeline/postprocessor.ts` | Response normalization, usage logging |

### Worker (`workers/lumen/`)

| File | Purpose |
|------|---------|
| `src/index.ts` | Hono app with routes, middleware, error handling |
| `src/types.ts` | Zod schemas for request validation, environment bindings |
| `src/routes/inference.ts` | `POST /inference` handler |
| `src/routes/embed.ts` | `POST /embed` handler |
| `src/routes/moderate.ts` | `POST /moderate` handler |
| `src/routes/transcribe.ts` | `POST /transcribe` handler |
| `src/auth/middleware.ts` | API key authentication middleware |
| `src/lib/client-factory.ts` | Creates `LumenClient` from worker environment |
| `src/lib/rate-limit.ts` | Threshold SDK rate limiting |

### Specs

| File | Purpose |
|------|---------|
| `docs/specs/lumen-spec.md` | Full architecture spec |
| `docs/specs/lumen-tool-calling-spec.md` | Tool calling extension spec |

---

## Updating Models

To swap a model, update the `MODELS` constant in `config.ts`. Model IDs follow the OpenRouter format (`provider/model-name`). Find available models at [openrouter.ai/models](https://openrouter.ai/models).

After changing a model:

1. Update its cost in `MODEL_COSTS` (same file)
2. Update any `TASK_REGISTRY` entries that reference it
3. Test with a simple inference call to confirm routing works

Cloudflare Workers AI models use the `@cf/` prefix and run through the `AI` binding (no API key needed).
