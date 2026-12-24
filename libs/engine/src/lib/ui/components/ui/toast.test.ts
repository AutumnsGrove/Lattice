import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("svelte-sonner", () => ({
	toast: {
		success: vi.fn(),
		error: vi.fn(),
	},
}));

import { toast as sonnerToast } from "svelte-sonner";
import { announceFormResult } from "./toast";

beforeEach(() => {
	vi.clearAllMocks();
});

describe("announceFormResult", () => {
	it("says nothing before an action has run", () => {
		// `form` is null on first render; toasting here would greet every visitor
		// to a panel with an error.
		announceFormResult(null);
		announceFormResult(undefined);

		expect(sonnerToast.success).not.toHaveBeenCalled();
		expect(sonnerToast.error).not.toHaveBeenCalled();
	});

	it("says nothing when the action returned neither outcome", () => {
		announceFormResult({});

		expect(sonnerToast.success).not.toHaveBeenCalled();
		expect(sonnerToast.error).not.toHaveBeenCalled();
	});

	it("reports an error with the action's own words as the description", () => {
		announceFormResult({ error: "Your guestbook couldn't reach the database." });

		expect(sonnerToast.error).toHaveBeenCalledWith(
			"That didn't work",
			expect.objectContaining({ description: "Your guestbook couldn't reach the database." }),
		);
	});

	it("lets the caller name the failure in its own terms", () => {
		announceFormResult(
			{ error: "Invalid form data" },
			{ failure: "Couldn't save guestbook settings" },
		);

		expect(sonnerToast.error).toHaveBeenCalledWith(
			"Couldn't save guestbook settings",
			expect.objectContaining({ description: "Invalid form data" }),
		);
	});

	it("prefers the action's success message, which knows which action ran", () => {
		// One page can carry several actions; only the action knows whether it was
		// a create, an archive or a delete.
		announceFormResult({ success: true, message: "Poll archived." }, { success: "Saved" });

		expect(sonnerToast.success).toHaveBeenCalledWith("Poll archived.", expect.anything());
	});

	it("falls back to the caller's success copy, then to a plain one", () => {
		announceFormResult({ success: true }, { success: "Guestbook settings saved" });
		expect(sonnerToast.success).toHaveBeenCalledWith("Guestbook settings saved", expect.anything());

		announceFormResult({ success: true });
		expect(sonnerToast.success).toHaveBeenLastCalledWith("Saved.", expect.anything());
	});

	it("reports the failure, not the success, when an action returns both", () => {
		// SvelteKit does not do this, but a panel that ever set both would show a
		// success toast over a failure and read as though it worked.
		announceFormResult({ success: true, error: "Something broke" });

		expect(sonnerToast.error).toHaveBeenCalled();
		expect(sonnerToast.success).not.toHaveBeenCalled();
	});
});
