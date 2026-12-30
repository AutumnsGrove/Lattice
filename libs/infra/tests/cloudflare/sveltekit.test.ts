/**
 * Tests for SvelteKit handle hook integration.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { createGroveHandle } from "../../src/cloudflare/sveltekit.js";
import { resetCloudflareEnv } from "../../src/testing/cloudflare-workers.js";
import { createMockD1, createMockR2, createMockKVNamespace } from "./helpers.js";

vi.mock("@autumnsgrove/grove-errors", () => ({
	logGroveError: vi.fn(),
}));

function createMockEvent() {
	return { locals: {} as Record<string, unknown> };
}

describe("createGroveHandle", () => {
	beforeEach(() => {
		resetCloudflareEnv();
	});

	it("should set ctx on event.locals when cloudflareEnv has bindings", async () => {
		const env = resetCloudflareEnv({
			DB: createMockD1(),
			BUCKET: createMockR2(),
			KV: createMockKVNamespace(),
		});

		const handle = createGroveHandle((env) => ({
			db: env.DB as unknown as D1Database,
			storage: env.BUCKET as unknown as R2Bucket,
			kv: env.KV as unknown as KVNamespace,
			env: env as Record<string, unknown>,
		}));

		const event = createMockEvent();
		const mockResponse = new Response("ok");
		const resolve = vi.fn().mockResolvedValue(mockResponse);

		const result = await handle({ event, resolve });

		expect(event.locals.ctx).toBeDefined();
		expect(event.locals.rawEnv).toBeUndefined(); // raw env is never attached to locals
		expect(result).toBe(mockResponse);
		expect(env.DB).toBeDefined();
		expect(resolve).toHaveBeenCalledWith(event);
	});

	it("should skip context creation and warn when cloudflareEnv has no bindings", async () => {
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

		const handle = createGroveHandle((env) => ({
			env: env as Record<string, unknown>,
		}));

		const event = createMockEvent(); // empty mock env
		const mockResponse = new Response("ok");
		const resolve = vi.fn().mockResolvedValue(mockResponse);

		const result = await handle({ event, resolve });

		expect(event.locals.ctx).toBeUndefined();
		expect(result).toBe(mockResponse);
		expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("cloudflareEnv not available"));

		warnSpy.mockRestore();
	});

	it("should throttle warnings to once per 60s window", async () => {
		const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

		const handle = createGroveHandle((env) => ({
			env: env as Record<string, unknown>,
		}));

		const resolve = vi.fn().mockResolvedValue(new Response("ok"));

		// First request warns
		await handle({ event: createMockEvent(), resolve });
		expect(warnSpy).toHaveBeenCalledTimes(1);

		// Rapid follow-up requests within 60s are suppressed
		await handle({ event: createMockEvent(), resolve });
		await handle({ event: createMockEvent(), resolve });
		expect(warnSpy).toHaveBeenCalledTimes(1);

		// After 60s, the warning fires again
		vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
		await handle({ event: createMockEvent(), resolve });
		expect(warnSpy).toHaveBeenCalledTimes(2);

		vi.restoreAllMocks();
	});

	it("should support partial context (db only)", async () => {
		resetCloudflareEnv({ DB: createMockD1() });

		const handle = createGroveHandle((env) => ({
			db: env.DB as unknown as D1Database,
			env: env as Record<string, unknown>,
		}));

		const event = createMockEvent();
		const resolve = vi.fn().mockResolvedValue(new Response("ok"));

		await handle({ event, resolve });

		expect(event.locals.ctx).toBeDefined();
	});
});
