import { describe, it, expect, vi, beforeEach } from "vitest";
import { createPulseErrorHook } from "../error-hook.js";

vi.mock("../emitter.js", () => ({
	emitPulseEvent: vi.fn(),
}));

import { emitPulseEvent } from "../emitter.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeEvent(pathname = "/garden", routeId: string | null = null) {
	return {
		url: new URL(`https://example.com${pathname}`),
		request: new Request(`https://example.com${pathname}`, {
			method: "GET",
		}),
		route: { id: routeId },
	};
}

// ---------------------------------------------------------------------------
// createPulseErrorHook
// ---------------------------------------------------------------------------

describe("createPulseErrorHook", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("emits error.server event with the correct app name", () => {
		const handleError = createPulseErrorHook({ app: "aspen" });
		const event = makeEvent("/garden", "/garden/[slug]");

		handleError({
			kind: "unknown",
			error: new Error("boom"),
			event: event as never,
		});

		expect(emitPulseEvent).toHaveBeenCalledOnce();
		const [eventName, opts] = vi.mocked(emitPulseEvent).mock.calls[0];
		expect(eventName).toBe("error.server");
		expect(opts?.app).toBe("aspen");
	});

	it("captures error message from Error objects", () => {
		const handleError = createPulseErrorHook({ app: "aspen" });
		const event = makeEvent("/garden");

		handleError({
			kind: "unknown",
			error: new Error("something broke"),
			event: event as never,
		});

		const opts = vi.mocked(emitPulseEvent).mock.calls[0][1];
		expect((opts?.metadata as Record<string, unknown>)?.message).toBe("something broke");
	});

	it("reads message from App.Error objects for app errors", () => {
		const handleError = createPulseErrorHook({ app: "aspen" });
		const event = makeEvent("/garden");

		handleError({
			kind: "app",
			error: { message: "app error message" },
			event: event as never,
		});

		const opts = vi.mocked(emitPulseEvent).mock.calls[0][1];
		expect((opts?.metadata as Record<string, unknown>)?.message).toBe("app error message");
	});

	it("reports the route status for app errors, not 500", () => {
		const handleError = createPulseErrorHook({ app: "aspen" });
		const event = makeEvent("/garden");

		handleError({
			kind: "app",
			error: { status: 404, message: "Not found", code: "GROVE-API-040" },
			event: event as never,
		});

		const opts = vi.mocked(emitPulseEvent).mock.calls[0][1];
		expect(opts?.status).toBe(404);
	});

	it("falls back to 'Unknown error' for anonymous thrown values", () => {
		const handleError = createPulseErrorHook({ app: "aspen" });
		const event = makeEvent("/garden");

		handleError({
			kind: "unknown",
			error: { weird: true },
			event: event as never,
		});

		const opts = vi.mocked(emitPulseEvent).mock.calls[0][1];
		expect((opts?.metadata as Record<string, unknown>)?.message).toBe("Unknown error");
	});

	it("truncates stack to MAX_STACK_LINES (5 lines)", () => {
		const handleError = createPulseErrorHook({ app: "aspen" });
		const event = makeEvent("/garden");

		const err = new Error("deep stack");
		err.stack = [
			"Error: deep stack",
			"  at a",
			"  at b",
			"  at c",
			"  at d",
			"  at e",
			"  at f",
			"  at g",
		].join("\n");

		handleError({
			kind: "unknown",
			error: err,
			event: event as never,
		});

		const opts = vi.mocked(emitPulseEvent).mock.calls[0][1];
		const stack = (opts?.metadata as Record<string, unknown>)?.stack as string;
		expect(stack.split("\n")).toHaveLength(5);
	});

	it("returns a generic user-facing error object", () => {
		const handleError = createPulseErrorHook({ app: "aspen" });
		const event = makeEvent("/garden");

		const result = handleError({
			kind: "unknown",
			error: new Error("oops"),
			event: event as never,
		});

		expect(result).toEqual({ message: "An unexpected error occurred.", code: "INTERNAL_ERROR" });
	});

	it("includes route from route.id when available", () => {
		const handleError = createPulseErrorHook({ app: "aspen" });
		const event = makeEvent("/garden/my-post", "/garden/[slug]");

		handleError({
			kind: "unknown",
			error: new Error("oops"),
			event: event as never,
		});

		const opts = vi.mocked(emitPulseEvent).mock.calls[0][1];
		expect(opts?.route).toBe("/garden/[slug]");
	});

	it("falls back to pathname when route.id is null", () => {
		const handleError = createPulseErrorHook({ app: "aspen" });
		const event = makeEvent("/some/path", null);

		handleError({
			kind: "unknown",
			error: new Error("oops"),
			event: event as never,
		});

		const opts = vi.mocked(emitPulseEvent).mock.calls[0][1];
		expect(opts?.route).toBe("/some/path");
	});

	it("handles undefined error gracefully", () => {
		const handleError = createPulseErrorHook({ app: "aspen" });
		const event = makeEvent("/garden");

		expect(() =>
			handleError({
				kind: "unknown",
				error: undefined,
				event: event as never,
			}),
		).not.toThrow();

		const opts = vi.mocked(emitPulseEvent).mock.calls[0][1];
		expect((opts?.metadata as Record<string, unknown>)?.message).toBe("Unknown error");
	});
});
