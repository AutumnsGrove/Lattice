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
import { feedStore } from "#lib/ui/stores/feed.svelte.js";
import { friendsStore } from "#lib/ui/stores/friends.svelte.js";
import { subscriptionsStore } from "#lib/ui/stores/subscriptions.svelte.js";
import { api } from "#lib/utils/api.js";

vi.mock("#lib/utils/api.js", () => ({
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

function apiReturns(
	items: ReturnType<typeof feedRow>[],
	unread = 0,
	subscriptions: { tenantId: string; name: string; subdomain: string }[] = [],
) {
	vi.mocked(api.get).mockImplementation(async (url: string) => {
		if (url.startsWith("/api/feed/unread")) return { unreadCount: unread };
		if (url === "/api/subscriptions") {
			return {
				items: subscriptions.map((grove) => ({ ...grove, subscribedAt: 1 })),
			};
		}
		return { items };
	});
}

function friend(overrides: Record<string, unknown> = {}) {
	return {
		tenantId: "tenant-a2a0",
		name: "a2a0",
		subdomain: "a2a0",
		source: "manual",
		...overrides,
	};
}

describe("LanternFollowing", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		feedStore.reset();
		friendsStore.setFriends([]);
		subscriptionsStore.reset();
	});

	it("lists the posts from the groves you follow", async () => {
		apiReturns([feedRow()]);

		render(LanternFollowing, { props: { visiting: null } });

		expect(await screen.findByText("A Post About Moss")).toBeTruthy();
		expect(screen.getByText("Dante's Grove")).toBeTruthy();
	});

	it("explains why the feed is empty without claiming the reader knows no one", async () => {
		apiReturns([]);

		render(LanternFollowing, { props: { visiting: null } });

		expect(await screen.findByText(/no grove is sending you email updates yet/i)).toBeTruthy();
		// #1907: the old copy said "you're not following anyone yet" while two
		// friendships existed. The empty feed must not speak for the whole panel.
		expect(screen.queryByText(/not following anyone yet/i)).toBeNull();
		expect(screen.getByText(/people you've added are in the people tab/i)).toBeTruthy();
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

/**
 * The People tab (#1907).
 *
 * The panel used to be the feed alone, on a ruling that read "the feed replaces
 * friends". A reader with friendships and no subscriptions saw them vanish — not
 * deleted, just unrendered, which is worse. These tests are the three things that
 * went wrong: friends invisible, state unseen, and a friend's grove a dead end.
 */
describe("LanternFollowing — People", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		feedStore.reset();
		friendsStore.setFriends([]);
		subscriptionsStore.reset();
	});

	async function openPeople() {
		render(LanternFollowing, { props: { visiting: null } });
		await fireEvent.click(await screen.findByRole("tab", { name: /people/i }));
	}

	it("lists a friend even when the feed has nothing to show", async () => {
		apiReturns([]);
		friendsStore.setFriends([friend()]);

		await openPeople();

		expect(await screen.findByText("a2a0")).toBeTruthy();
		expect(screen.getByText("friend")).toBeTruthy();
	});

	it("says a friend's posts are not in the feed yet", async () => {
		apiReturns([]);
		friendsStore.setFriends([friend()]);

		await openPeople();

		expect(await screen.findByText(/their posts aren't in your feed yet/i)).toBeTruthy();
	});

	// #1921: the name is the row. It used to share a line with the buttons and a
	// hint phrase, in a column narrow enough that the name was ellipsised to
	// nothing — the list showed relationships and no people.
	it("shows the tenant name and subdomain beside a friend", async () => {
		apiReturns([]);
		friendsStore.setFriends([friend({ name: "Dante's Grove", subdomain: "dantedino" })]);

		await openPeople();

		expect(await screen.findByText("Dante's Grove")).toBeTruthy();
		expect(screen.getByText("dantedino.grove.place")).toBeTruthy();
	});

	it("marks a grove once, even when you are both friend and subscriber", async () => {
		apiReturns([], 0, [{ tenantId: "tenant-a2a0", name: "a2a0", subdomain: "a2a0" }]);
		friendsStore.setFriends([friend()]);

		await openPeople();

		expect(await screen.findByText("subscribed")).toBeTruthy();
		// One row for one person: the name appears once, with both markers.
		expect(screen.getAllByText("a2a0")).toHaveLength(1);
		expect(screen.getByText("friend")).toBeTruthy();
		expect(screen.queryByText(/their posts aren't in your feed yet/i)).toBeNull();
	});

	it("offers the subscription from a friend's own grove instead of nothing", async () => {
		apiReturns([]);
		friendsStore.setFriends([friend()]);

		render(LanternFollowing, {
			props: { visiting: { tenantId: "tenant-a2a0", name: "a2a0", subdomain: "a2a0" } },
		});

		// The visiting card no longer hides itself for a friend (#1907).
		expect(await screen.findByText("You're visiting")).toBeTruthy();
		expect(screen.getByText("Friend")).toBeTruthy();
		expect(screen.getByLabelText(/get email updates from a2a0/i)).toBeTruthy();
	});

	it("subscribes from the person row and records the grove", async () => {
		apiReturns([]);
		friendsStore.setFriends([friend()]);
		vi.mocked(api.post).mockResolvedValue({ success: true });

		await openPeople();
		await fireEvent.click(await screen.findByLabelText(/subscribe to a2a0's email updates/i));

		expect(vi.mocked(api.post)).toHaveBeenCalledWith("/api/subscriptions/tenant-a2a0", {
			timezone: expect.any(String),
		});
		expect(await screen.findByText("subscribed")).toBeTruthy();
	});
});
