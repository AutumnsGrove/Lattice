/**
 * `createZephyrClient` — a Worker with a ZEPHYR binding and no key cannot send.
 *
 * The client hashes the key into `X-Zephyr-Binding`, so an empty key is
 * `sha256("")` and every send is a 401. `grove-export` shipped that way and the
 * failure was swallowed in a `console.warn` (#1883). Asking for a client is the
 * first honest moment to say the secret is missing.
 */

import { describe, it, expect } from "vitest";
import { createZephyrClient, ZephyrConfigError } from "./factory";

const binding = {
	fetch: async () => new Response("{}"),
};

describe("createZephyrClient", () => {
	it("throws when a binding is present and the key is not", () => {
		expect(() => createZephyrClient({ ZEPHYR: binding })).toThrow(ZephyrConfigError);
	});

	it("names the secret and the remedy in the message", () => {
		expect(() => createZephyrClient({ ZEPHYR: binding, ZEPHYR_API_KEY: "" })).toThrow(
			/ZEPHYR_API_KEY is not set[\s\S]*gw secret apply/,
		);
	});

	it("builds a client when the binding and the key are both there", () => {
		const client = createZephyrClient({
			ZEPHYR: binding,
			ZEPHYR_API_KEY: "a-real-key-value",
		});

		expect(client).toBeDefined();
	});

	it("leaves a public-HTTP caller alone when there is no binding", () => {
		// No binding means no `X-Zephyr-Binding` header is built, so an empty key is
		// a 401 the caller sees as a normal error response — not a config fault.
		const client = createZephyrClient({ ZEPHYR_API_KEY: "a-real-key-value" });

		expect(client).toBeDefined();
	});
});
