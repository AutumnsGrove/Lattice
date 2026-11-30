/**
 * LanternFollowing — the panel's feed column (#1548).
 *
 * The subject is what a reader sees and what unfollowing does: the list, the empty
 * state, the unread badge, and an unfollow that removes the row rather than
 * pretending it worked.
 */

import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import LanternFollowing from "./LanternFollowing.svelte";
import { feedStore } from "$lib/ui/stores/feed.svelte";
import { api } from "$lib/utils/api";

vi.mock("$lib/utils/api", () => ({
	api: {
		get: vi.fn(),
		post: vi.fn(),
		delete: vi.fn(),
	},
}));

function feedRow(overrides: Record<string, unknown> = {}) {
	return {
		id: "item-1",
		tenant_id: "tenant-dante",
		tenant_name: "Dante's Grove",
		tenant_subdomain: "dantedino",
		post_slug: "a-post",
		post_title: "A Post About Moss",
		post_excerpt: null,
		published_at: Math.floor(Date.now() / 1000),
		...overrides,
	};
}

function apiReturns(items: ReturnType<typeof feedRow>[], unread = 0) {
	vi.mocked(api.get).mockImplementation(async (url: string) => {
		if (url.startsWith("/api/feed/unread")) return { unreadCount: unread };
		return { items };
	});
}

describe("LanternFollowing", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		feedStore.reset();
	});

	it("lists the posts from the groves you follow", async () => {
		apiReturns([feedRow()]);

		render(LanternFollowing, { props: { visiting: null } });

		expect(await screen.findByText("A Post About Moss")).toBeTruthy();
		expect(screen.getByText("Dante's Grove")).toBeTruthy();
	});

	it("explains how to follow when the feed is empty", async () => {
		apiReturns([]);

		render(LanternFollowing, { props: { visiting: null } });

		expect(await screen.findByText(/not following anyone yet/i)).toBeTruthy();
		expect(screen.getByText(/subscribe to a grove's email updates/i)).toBeTruthy();
	});

	it("shows how many posts are new, and clears the badge once seen", async () => {
		apiReturns([feedRow()], 3);

		render(LanternFollowing, { props: { visiting: null } });

		expect(await screen.findByLabelText("3 new posts")).toBeTruthy();
		// Opening the feed marks it read.
		await waitFor(() =>
			expect(vi.mocked(api.post)).toHaveBeenCalledWith("/api/feed/mark-read", {}),
		);
	});

	it("unfollows from the row, and says the email stops too", async () => {
		apiReturns([feedRow()]);
		vi.mocked(api.delete).mockResolvedValue({ success: true });

		render(LanternFollowing, { props: { visiting: null } });
		const button = await screen.findByLabelText("Unfollow Dante's Grove (also stops email)");

		await fireEvent.click(button);

		expect(vi.mocked(api.delete)).toHaveBeenCalledWith("/api/feed/tenant-dante");
		await waitFor(() => expect(screen.queryByText("A Post About Moss")).toBeNull());
	});

	it("keeps the row and says so when the unfollow fails", async () => {
		apiReturns([feedRow()]);
		vi.mocked(api.delete).mockRejectedValue(new Error("nope"));

		render(LanternFollowing, { props: { visiting: null } });
		await fireEvent.click(
			await screen.findByLabelText("Unfollow Dante's Grove (also stops email)"),
		);

		expect(await screen.findByRole("alert")).toHaveProperty(
			"textContent",
			expect.stringContaining("Could not unfollow Dante's Grove"),
		);
		expect(screen.getByText("A Post About Moss")).toBeTruthy();
	});
});
