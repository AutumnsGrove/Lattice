/**
 * The welcome email is the first thing a new Wanderer ever receives.
 * It comes from Grove — never from a person.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const send = vi.fn();

vi.mock("@autumnsgrove/lattice/zephyr", () => ({
	ZephyrClient: class {
		send = send;
	},
}));

vi.mock("./tokens", () => ({
	generateUnsubscribeUrl: vi.fn().mockResolvedValue("https://grove.place/unsubscribe?t=abc"),
}));

import { sendWelcomeEmail } from "./send";

describe("sendWelcomeEmail", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		send.mockResolvedValue({ success: true, messageId: "msg_123" });
	});

	it("sends as Grove, not as a person", async () => {
		await sendWelcomeEmail("new-wanderer@example.com", "zephyr-key");

		expect(send).toHaveBeenCalledOnce();
		const request = send.mock.calls[0][0];

		expect(request.from).toBe("hello@grove.place");
		expect(request.fromName).toBe("Grove");
	});

	it("names the sender as bare address plus name, so Zephyr builds one header", async () => {
		await sendWelcomeEmail("new-wanderer@example.com", "zephyr-key");

		const request = send.mock.calls[0][0];

		// A pre-formatted "Grove <hello@grove.place>" here would become
		// "Grove <Grove <hello@grove.place>>" once Zephyr assembles it.
		expect(request.from).not.toContain("<");
		expect(request.fromName).not.toContain("<");
	});
});
