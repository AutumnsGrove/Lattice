/**
 * Lumen Task Router
 *
 * Routes tasks to the appropriate provider and model based on configuration.
 * Handles fallback logic when providers fail.
 */

import { getModelCapabilities, getTaskConfig, resolveModelId, type TaskConfig } from "./config.js";
import { AllProvidersFailedError, LumenError } from "./errors.js";
import type {
	LumenMessage,
	LumenProviderName,
	LumenRequest,
	LumenTask,
	LumenToolCall,
	LumenToolChoice,
	LumenToolDefinition,
} from "./types.js";
import type {
	ProviderRegistry,
	LumenProvider,
	LumenProviderResponse,
	LumenInferenceOptions,
} from "./providers/index.js";

// =============================================================================
// TYPES
// =============================================================================

export interface RouteResult {
	/** Provider to use */
	provider: LumenProviderName;

	/** Model to use */
	model: string;

	/** Task configuration */
	config: TaskConfig;
}

export interface ExecuteResult {
	/** Provider response */
	response: LumenProviderResponse;

	/** Provider that succeeded */
	provider: LumenProviderName;

	/** Model that was used */
	model: string;

	/**
	 * True when the primary model did not answer and a fallback did.
	 *
	 * A downgraded answer looks like any other: same shape, same usage record,
	 * a different model id nobody reads. This is the flag that makes it
	 * attributable (#1707).
	 */
	usedFallback: boolean;

	/** The model that was meant to answer, when a fallback answered instead. */
	fallbackFrom?: string;

	/** Tool calls from the model (propagated from provider response) */
	toolCalls?: LumenToolCall[];
}

// =============================================================================
// ROUTING
// =============================================================================

/**
 * Determine the route for a task (which provider/model to use)
 */
export function routeTask(
	task: LumenTask,
	providers: ProviderRegistry,
	modelOverride?: string,
): RouteResult {
	const config = getTaskConfig(task);
	const override = modelOverride ? resolveModelId(modelOverride) : undefined;

	// Check if primary provider is available
	const primaryAvailable = providers[config.primaryProvider] !== undefined;

	// Use model override if specified, otherwise use primary model
	const model = override ?? config.primaryModel;

	// If primary is available, use it
	if (primaryAvailable) {
		return {
			provider: config.primaryProvider,
			model,
			config,
		};
	}

	// Try fallback chain
	for (const fallback of config.fallbackChain) {
		if (providers[fallback.provider] !== undefined) {
			return {
				provider: fallback.provider,
				model: override ?? fallback.model,
				config,
			};
		}
	}

	// No providers available
	throw new LumenError(`No providers available for task "${task}"`, "ALL_PROVIDERS_FAILED", {
		task,
	});
}

// =============================================================================
// EXECUTION WITH FALLBACK
// =============================================================================

/**
 * Does this failure mean the provider refused our `max_tokens` (or the requested
 * tokens plus the prompt) rather than failing for a reason of its own?
 *
 * Providers word this differently — OpenRouter passes through whatever the
 * underlying model says — so match on the concept, not on one string.
 */
const MAX_TOKENS_REJECTION =
	/max[_ ]?tokens|maximum context|context length|max(?:imum)? output|completion tokens|too many tokens|token limit/i;

export function isMaxTokensRejection(err: unknown): boolean {
	const message = err instanceof Error ? err.message : "";
	return MAX_TOKENS_REJECTION.test(message);
}

/**
 * Execute a request with automatic fallback on failure.
 * Tries primary provider first, then falls back through the chain.
 *
 * When `model` is explicitly specified, fallbacks are skipped — the user
 * chose a specific model (e.g., BYOK Timeline users), so trying other
 * models on failure would be unexpected.
 */
export async function executeWithFallback(
	task: LumenTask,
	messages: LumenMessage[],
	providers: ProviderRegistry,
	options: {
		model?: string;
		maxTokens?: number;
		temperature?: number;
		timeoutMs?: number;
		apiKeyOverride?: string;
		tools?: LumenToolDefinition[];
		toolChoice?: LumenToolChoice;
	} = {},
): Promise<ExecuteResult> {
	const config = getTaskConfig(task);
	// A retired ID becomes the model that replaced it, so the provider gets a model
	// it still serves and the answer is priced at the right rate.
	const modelOverride = options.model ? resolveModelId(options.model) : undefined;
	const attempts: Array<{
		provider: LumenProviderName;
		model: string;
		error: string;
	}> = [];

	// Build execution chain: primary + fallbacks
	const chain: Array<{ provider: LumenProviderName; model: string }> = [];

	// When model is explicitly specified OR tools are provided, skip fallback chain.
	// Model override: user chose this model — don't silently switch.
	// Tools: schemas are model-specific, falling back with the same tools is unpredictable.
	const skipFallbacks = !!modelOverride || !!options.tools;

	// Add primary if available
	if (providers[config.primaryProvider]) {
		chain.push({
			provider: config.primaryProvider,
			model: modelOverride ?? config.primaryModel,
		});
	}

	// Add fallbacks (unless model override was specified)
	if (!skipFallbacks) {
		for (const fallback of config.fallbackChain) {
			if (providers[fallback.provider]) {
				chain.push({
					provider: fallback.provider,
					model: fallback.model,
				});
			}
		}
	}

	if (chain.length === 0) {
		throw new AllProvidersFailedError(task, [
			{
				provider: config.primaryProvider,
				model: config.primaryModel,
				error: "Provider not configured",
			},
		]);
	}

	// What the primary was supposed to be, so a fallback answer can say what it
	// replaced.
	const intendedModel = modelOverride ?? config.primaryModel;
	const requestedMaxTokens = options.maxTokens ?? config.defaultMaxTokens;

	// Try each provider in the chain
	for (const { provider: providerName, model } of chain) {
		const provider = providers[providerName];
		if (!provider) continue;

		// A caller's max_tokens is headroom, not a target, and a provider refuses a
		// request above its model's ceiling rather than clamping it. Asking for the
		// smaller of the two keeps the caller's intent and still produces output —
		// skipping the model instead would fail the call outright when every
		// candidate is capped below the request (#1707).
		const ceiling = getModelCapabilities(model)?.maxOutputTokens;
		const maxTokensForModel =
			ceiling == null ? requestedMaxTokens : Math.min(requestedMaxTokens, ceiling);

		if (ceiling != null && requestedMaxTokens > ceiling) {
			console.warn(
				`[Lumen/Router] ${model} caps completions at ${ceiling}; asking for ${ceiling}, not ${requestedMaxTokens}`,
			);
		}

		// Build providerOptions to carry tool definitions through to the provider
		const providerOptions: Record<string, unknown> | undefined = options.tools
			? {
					tools: options.tools,
					...(options.toolChoice !== undefined && {
						toolChoice: options.toolChoice,
					}),
				}
			: undefined;

		const inferenceOptions: LumenInferenceOptions = {
			maxTokens: maxTokensForModel,
			temperature: options.temperature ?? config.defaultTemperature,
			timeoutMs: options.timeoutMs,
			apiKeyOverride: options.apiKeyOverride,
			providerOptions,
		};

		try {
			const response = await provider.inference(model, messages, inferenceOptions);

			const usedFallback = model !== intendedModel;
			if (usedFallback) {
				console.warn(`[Lumen/Router] ${task} answered by fallback ${model} after ${intendedModel}`);
			}

			return {
				response,
				provider: providerName,
				model,
				usedFallback,
				...(usedFallback && { fallbackFrom: intendedModel }),
				toolCalls: response.toolCalls,
			};
		} catch (err) {
			// A caller's ceiling is headroom, not a target. Models have wildly
			// different maximum completion lengths, and a provider rejects a
			// request whose max_tokens is over its model's limit rather than
			// clamping it — which would otherwise cost the whole call (and, on the
			// timeline path, the day's summary) for a number nobody needed.
			// One retry at the task default keeps the caller's intent and still
			// produces output.
			if (requestedMaxTokens > config.defaultMaxTokens && isMaxTokensRejection(err)) {
				console.warn(
					`[Lumen/Router] ${model} rejected max_tokens=${requestedMaxTokens}, retrying at ${config.defaultMaxTokens}`,
				);
				try {
					const response = await provider.inference(model, messages, {
						...inferenceOptions,
						maxTokens: config.defaultMaxTokens,
					});

					const usedFallback = model !== intendedModel;
					return {
						response,
						provider: providerName,
						model,
						usedFallback,
						...(usedFallback && { fallbackFrom: intendedModel }),
						toolCalls: response.toolCalls,
					};
				} catch (retryErr) {
					attempts.push({
						provider: providerName,
						model,
						error: `max_tokens retry at ${config.defaultMaxTokens} also failed: ${
							retryErr instanceof Error ? retryErr.message : "Unknown error"
						}`,
					});
					continue;
				}
			}

			attempts.push({
				provider: providerName,
				model,
				error: err instanceof Error ? err.message : "Unknown error",
			});
			// Continue to next provider in chain
		}
	}

	// All providers failed
	throw new AllProvidersFailedError(task, attempts);
}

// =============================================================================
// SPECIALIZED EXECUTION
// =============================================================================

/**
 * Execute an embedding request with fallback chain
 * Tries OpenRouter first (Perplexity Embed 0.6B), falls back to BGE-M3.
 */
export async function executeEmbedding(
	input: string | string[],
	providers: ProviderRegistry,
	model?: string,
): Promise<{
	embeddings: number[][];
	tokens: number;
	model: string;
	provider: LumenProviderName;
}> {
	const config = getTaskConfig("embedding");
	const attempts: Array<{
		provider: LumenProviderName;
		model: string;
		error: string;
	}> = [];

	// Build the execution chain from config
	const chain: Array<{ provider: LumenProviderName; model: string }> = [];

	// Add primary if available
	if (providers[config.primaryProvider]) {
		chain.push({
			provider: config.primaryProvider,
			model: model ?? config.primaryModel,
		});
	}

	// Add fallbacks
	for (const fallback of config.fallbackChain) {
		if (providers[fallback.provider]) {
			chain.push({
				provider: fallback.provider,
				model: model ?? fallback.model,
			});
		}
	}

	if (chain.length === 0) {
		throw new AllProvidersFailedError("embedding", [
			{
				provider: config.primaryProvider,
				model: config.primaryModel,
				error: "No embedding providers configured",
			},
		]);
	}

	// Try each provider in the chain
	for (const { provider: providerName, model: embedModel } of chain) {
		const provider = providers[providerName];
		if (!provider?.embed) continue;

		try {
			const result = await provider.embed(embedModel, input);
			return {
				embeddings: result.embeddings,
				tokens: result.tokens,
				model: embedModel,
				provider: providerName,
			};
		} catch (err) {
			attempts.push({
				provider: providerName,
				model: embedModel,
				error: err instanceof Error ? err.message : "Unknown error",
			});
		}
	}

	throw new AllProvidersFailedError("embedding", attempts);
}

/**
 * Execute a moderation request with fallback chain.
 * GPT-oss Safeguard 20B → LlamaGuard 4 12B → DeepSeek V3.2 (all OpenRouter).
 */
export async function executeModeration(
	content: string,
	providers: ProviderRegistry,
	model?: string,
): Promise<{
	safe: boolean;
	categories: string[];
	confidence: number;
	model: string;
	provider: LumenProviderName;
}> {
	const config = getTaskConfig("moderation");
	const attempts: Array<{
		provider: LumenProviderName;
		model: string;
		error: string;
	}> = [];

	// Build the execution chain from config
	const chain: Array<{ provider: LumenProviderName; model: string }> = [];

	// Add primary if available
	if (providers[config.primaryProvider]) {
		chain.push({
			provider: config.primaryProvider,
			model: model ?? config.primaryModel,
		});
	}

	// Add fallbacks
	for (const fallback of config.fallbackChain) {
		if (providers[fallback.provider]) {
			chain.push({
				provider: fallback.provider,
				model: model ?? fallback.model,
			});
		}
	}

	if (chain.length === 0) {
		throw new AllProvidersFailedError("moderation", [
			{
				provider: config.primaryProvider,
				model: config.primaryModel,
				error: "No moderation providers configured",
			},
		]);
	}

	// Try each provider in the chain
	for (const { provider: providerName, model: modModel } of chain) {
		const provider = providers[providerName];
		if (!provider?.moderate) continue;

		try {
			const result = await provider.moderate(modModel, content);
			return {
				safe: result.safe,
				categories: result.categories,
				confidence: result.confidence,
				model: modModel,
				provider: providerName,
			};
		} catch (err) {
			attempts.push({
				provider: providerName,
				model: modModel,
				error: err instanceof Error ? err.message : "Unknown error",
			});
		}
	}

	throw new AllProvidersFailedError("moderation", attempts);
}
