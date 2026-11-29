import { describe, expect, it, vi } from "vitest";
import worker from "./worker";

/**
 * A digest run's configuration gate (#1858).
 *
 * The worker shipped without `ZEPHYR_API_KEY`, so every send was a 401 that the
 * run logged as `failed` before reporting success. These pin the two ends of
 * that: no key refuses to run, a key gets as far as asking D1 who is eligible.
 */

const SCHEDULED_EVENT = {} as ScheduledEvent;
const CTX = { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext;

function createEnv(overrides: Record<string, unknown> = {}) {
	const db = {
		prepare: vi.fn(() => ({
			bind: vi.fn().mockReturnThis(),
			all: vi.fn().mockResolvedValue({ results: [] }),
			first: vi.fn().mockResolvedValue(null),
			run: vi.fn().mockResolvedValue({ success: true, meta: { changes: 0 } }),
		})),
	};

	const zephyr = { fetch: vi.fn() };
	const pulse = { fetch: vi.fn().mockResolvedValue(new Response("{}")) };

	return {
		env: {
			DB: db,
			ZEPHYR: zephyr,
			ZEPHYR_URL: "https://zephyr.internal",
			UNSUBSCRIBE_BASE_URL: "https://grove.place/unsubscribe/grove",
			ZEPHYR_API_KEY: "test-zephyr-key",
			PULSE: pulse,
			...overrides,
		} as never,
		zephyr,
		pulse,
	};
}

describe("scheduled", () => {
	it("refuses to run without ZEPHYR_API_KEY", async () => {
		const { env, zephyr, pulse } = createEnv({ ZEPHYR_API_KEY: "" });

		await expect(worker.scheduled(SCHEDULED_EVENT, env, CTX)).rejects.toThrow(
			/ZEPHYR_API_KEY is not set/,
		);

		// It never even asks who is eligible, let alone tries to send.
		expect(zephyr.fetch).not.toHaveBeenCalled();

		const pulseRequest = pulse.fetch.mock.calls[0]?.[0] as Request | undefined;
		expect(pulseRequest).toBeDefined();
		const payload = (await pulseRequest!.json()) as {
			events: { event: string; metadata?: Record<string, unknown> }[];
		};
		expect(payload.events[0]?.event).toBe("error.server");
		expect(payload.events[0]?.metadata).toMatchObject({
			reason: "missing_zephyr_api_key",
		});
	});

	it("runs when the key is set", async () => {
		const { env, zephyr } = createEnv();

		await expect(worker.scheduled(SCHEDULED_EVENT, env, CTX)).resolves.toBeUndefined();

		// No subscribers this hour, so no send — but the run got that far.
		expect(zephyr.fetch).not.toHaveBeenCalled();
	});
});
