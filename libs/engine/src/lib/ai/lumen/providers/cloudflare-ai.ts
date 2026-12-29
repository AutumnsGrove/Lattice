/**
 * Cloudflare Workers AI Provider
 *
 * Local AI inference using Cloudflare's Workers AI binding.
 * Used for moderation (LlamaGuard) and embeddings (BGE).
 *
 * Benefits:
 * - Zero network latency (runs in the same edge location)
 * - No API keys needed (uses binding)
 * - Included in Workers pricing
 * - Data never leaves Cloudflare's network (ZDR by design)
 *
 * @see https://developers.cloudflare.com/workers-ai/
 */

import { PROVIDERS, MODELS } from "../config.js";
import { ProviderError, ProviderTimeoutError } from "../errors.js";
import type { LumenMessage, LumenProviderName, LumenModerationCategory } from "../types.js";
import type { LumenInferenceOptions, LumenProvider, LumenProviderResponse } from "./types.js";
import { env as cloudflareEnv } from "cloudflare:workers";

// =============================================================================
// TYPES
// =============================================================================

/**
 * Cloudflare AI binding types (simplified interfaces)
 *
 * These are minimal type definitions for the Cloudflare Workers AI binding.
 * The full types are available from @cloudflare/workers-types, but we define
 * simplified versions here to:
 *
 * 1. Avoid version coupling with @cloudflare/workers-types
 * 2. Document exactly what we use from the API
 * 3. Provide clearer error messages during development
 *
 * The `Ai` binding type itself comes from the Workers runtime and is globally
 * available when deployed to Cloudflare. For local development, use wrangler
 * which provides the binding automatically.
 *
 * @see https://developers.cloudflare.com/workers-ai/configuration/bindings/
 */
type AiTextGenerationInput = {
	prompt?: string;
	messages?: Array<{
		role: string;
		content:
			| string
			| Array<{
					type: string;
					text?: string;
					image_url?: { url: string };
			  }>;
	}>;
	max_tokens?: number;
	temperature?: number;
	stream?: boolean;
};

type AiTextGenerationOutput = {
	response?: string;
	// Streaming returns a ReadableStream
};

type AiTextEmbeddingsInput = {
	text: string | string[];
};

type AiTextEmbeddingsOutput = {
	shape: number[];
	data: number[][];
};

type AiTranscriptionInput = {
	audio: number[];
};

type AiTranscriptionOutput = {
	text: string;
	word_count?: number;
	words?: Array<{
		word: string;
		start: number;
		end: number;
	}>;
	vtt?: string;
};

// LlamaGuard response categories
const LLAMAGUARD_CATEGORIES: Record<string, LumenModerationCategory> = {
	S1: "violence",
	S2: "hate",
	S3: "sexual",
	S4: "dangerous",
	S5: "self_harm",
	S6: "illegal",
	S7: "harassment",
};

// =============================================================================
// PROVIDER IMPLEMENTATION
// =============================================================================

export class CloudflareAIProvider implements LumenProvider {
	readonly name: LumenProviderName = "cloudflare-ai";

	private readonly ai: Ai;

	constructor(ai: Ai) {
		this.ai = ai;
	}

	// ===========================================================================
	// INFERENCE (for moderation models that use chat format)
	// ===========================================================================

	async inference(
		model: string,
		messages: LumenMessage[],
		options: LumenInferenceOptions,
	): Promise<LumenProviderResponse> {
		const timeoutMs = options.timeoutMs ?? PROVIDERS["cloudflare-ai"].timeoutMs;

		// Workers AI has no tool-calling path here: the formatter below keeps only
		// role and content, so a tool turn would arrive with its ids silently
		// stripped and the model would see prose where a result belonged. Refuse
		// instead of pretending. The router already skips fallbacks when tools are
		// present, so this is a guard against a caller re-sending history without
		// its tool definitions, not a limit on the normal path.
		if (messages.some((m) => m.role === "tool" || m.toolCalls?.length)) {
			throw new ProviderError(
				this.name,
				"Tool calls are not supported by the Cloudflare Workers AI provider. Use an OpenRouter-routed model for tool use.",
			);
		}

		try {
			// Format messages, preserving multimodal content for vision models
			const formattedMessages = messages.map((m) => {
				if (typeof m.content === "string") {
					return { role: m.role, content: m.content };
				}

				// Check if this message has image content parts
				const hasImages = m.content.some((p) => p.type === "image_url");

				if (hasImages) {
					// Vision model: preserve multimodal content parts
					return {
						role: m.role,
						content: m.content.map((p) => {
							if (p.type === "text") {
								return { type: "text" as const, text: p.text ?? "" };
							}
							return {
								type: "image_url" as const,
								image_url: { url: p.image_url?.url ?? "" },
							};
						}),
					};
				}

				// Text-only multipart: collapse to string
				return {
					role: m.role,
					content: m.content.map((p) => p.text ?? "").join("\n"),
				};
			});

			const startTime = Date.now();

			// Create a timeout promise
			const timeoutPromise = new Promise<never>((_, reject) => {
				setTimeout(() => reject(new Error("Timeout")), timeoutMs);
			});

			// Run inference with timeout
			const result = await Promise.race([
				this.ai.run(
					model as Parameters<Ai["run"]>[0],
					{
						messages: formattedMessages,
						max_tokens: options.maxTokens,
						temperature: options.temperature,
					} as AiTextGenerationInput,
				) as Promise<AiTextGenerationOutput>,
				timeoutPromise,
			]);

			const _latency = Date.now() - startTime;
			const content = result.response ?? "";

			// Estimate tokens (CF AI doesn't return usage)
			const inputTokens = this.estimateTokens(messages);
			const outputTokens = Math.ceil(content.length / 4);

			return {
				content,
				usage: {
					input: inputTokens,
					output: outputTokens,
					cost: 0, // CF AI is included in Workers pricing
					costSource: "catalog",
				},
				model,
			};
		} catch (err) {
			if (err instanceof Error && err.message === "Timeout") {
				throw new ProviderTimeoutError(this.name, timeoutMs);
			}

			throw new ProviderError(
				this.name,
				err instanceof Error ? err.message : "Unknown error",
				undefined,
				err,
			);
		}
	}

	// ===========================================================================
	// EMBEDDINGS
	// ===========================================================================

	async embed(
		model: string,
		input: string | string[],
	): Promise<{ embeddings: number[][]; tokens: number }> {
		try {
			const texts = Array.isArray(input) ? input : [input];

			const result = (await this.ai.run(
				model as Parameters<Ai["run"]>[0],
				{
					text: texts,
				} as AiTextEmbeddingsInput,
			)) as AiTextEmbeddingsOutput;

			// Estimate tokens
			const tokens = texts.reduce((sum, t) => sum + Math.ceil(t.length / 4), 0);

			return {
				embeddings: result.data,
				tokens,
			};
		} catch (err) {
			throw new ProviderError(
				this.name,
				err instanceof Error ? err.message : "Embedding failed",
				undefined,
				err,
			);
		}
	}

	// ===========================================================================
	// MODERATION
	// ===========================================================================

	async moderate(
		model: string,
		content: string,
	): Promise<{ safe: boolean; categories: string[]; confidence: number }> {
		try {
			// LlamaGuard expects a conversation format
			const result = (await this.ai.run(
				model as Parameters<Ai["run"]>[0],
				{
					messages: [{ role: "user", content }],
				} as AiTextGenerationInput,
			)) as AiTextGenerationOutput;

			const response = (result.response ?? "").toLowerCase();

			// LlamaGuard returns "safe" or "unsafe" followed by category codes
			const isSafe = response.startsWith("safe");

			const categories: LumenModerationCategory[] = [];
			if (!isSafe) {
				// Parse categories (e.g., "unsafe\nS1,S3" or "unsafe S1")
				for (const [code, category] of Object.entries(LLAMAGUARD_CATEGORIES)) {
					if (response.includes(code.toLowerCase())) {
						categories.push(category);
					}
				}
			}

			return {
				safe: isSafe,
				categories,
				confidence: isSafe ? 1.0 : 0.9, // LlamaGuard doesn't return confidence, estimate
			};
		} catch (err) {
			throw new ProviderError(
				this.name,
				err instanceof Error ? err.message : "Moderation failed",
				undefined,
				err,
			);
		}
	}

	// ===========================================================================
	// TRANSCRIPTION (WHISPER)
	// ===========================================================================

	/**
	 * Transcribe audio to text using Whisper.
	 *
	 * @param model - The Whisper model to use (e.g., CF_WHISPER_TURBO)
	 * @param audio - Audio data as Uint8Array
	 * @returns Transcription result with text and word count
	 */
	async transcribe(
		model: string,
		audio: Uint8Array,
	): Promise<{ text: string; wordCount: number; duration: number }> {
		const startTime = Date.now();

		try {
			// Convert Uint8Array to number[] for the CF AI binding
			const audioArray = [...audio];

			const result = (await this.ai.run(
				model as Parameters<Ai["run"]>[0],
				{
					audio: audioArray,
				} as AiTranscriptionInput,
			)) as AiTranscriptionOutput;

			const _latency = Date.now() - startTime;

			// Estimate duration from word count (approx 150 words/minute for speech)
			// Note: This is approximate; recordings with long pauses may differ
			const wordCount = result.word_count ?? result.text.split(/\s+/).length;
			const estimatedDuration = Math.min((wordCount / 150) * 60, 600); // Cap at 10 minutes

			// If we have word timestamps, use actual duration from last word
			let duration = estimatedDuration;
			if (result.words && result.words.length > 0) {
				const lastWord = result.words[result.words.length - 1];
				duration = lastWord.end;
			}

			return {
				text: result.text,
				wordCount,
				duration,
			};
		} catch (err) {
			throw new ProviderError(
				this.name,
				err instanceof Error ? err.message : "Transcription failed",
				undefined,
				err,
			);
		}
	}

	// ===========================================================================
	// HEALTH CHECK
	// ===========================================================================

	async healthCheck(): Promise<boolean> {
		// The binding, not a model, is what goes missing. This used to run a BGE
		// embedding as a probe, but that model is not in the registry any more —
		// and a probe that needs a model agreement the deployment may not have
		// reports the provider as down for the wrong reason.
		return typeof this.ai?.run === "function";
	}

	// ===========================================================================
	// HELPERS
	// ===========================================================================

	private estimateTokens(messages: LumenMessage[]): number {
		let chars = 0;
		for (const msg of messages) {
			if (typeof msg.content === "string") {
				chars += msg.content.length;
			} else {
				for (const part of msg.content) {
					if (part.type === "text" && part.text) {
						chars += part.text.length;
					}
				}
			}
		}
		return Math.ceil(chars / 4);
	}
}

// =============================================================================
// FACTORY
// =============================================================================

/**
 * Create a Cloudflare AI provider instance
 *
 * @param ai - The Ai binding from cloudflareEnv.AI
 */
export function createCloudflareAIProvider(ai: Ai): CloudflareAIProvider {
	return new CloudflareAIProvider(ai);
}
