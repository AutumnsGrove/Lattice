<!--
	LanternFollowing — the panel's right-hand column: Posts, and People (#1548, #1907).

	Following is the email subscription, so unfollowing stops the digest too. But a
	friend is not a subscription, and for one release this column said otherwise by
	omission: it was the feed alone, and a reader with two friendships and no
	subscriptions read "you're not following anyone yet" (#1907). Two tabs answer two
	different questions — what you read, and who you know — and People shows both
	relationships on one row per grove.
-->
<script lang="ts">
	import { onMount } from "svelte";
	import { feedStore } from "$lib/ui/stores/feed.svelte";
	import { friendsStore } from "$lib/ui/stores/friends.svelte";
	import { lanternStore } from "$lib/ui/stores/lantern.svelte";
	import LanternVisitingCard from "./LanternVisitingCard.svelte";
	import LanternPeople from "./LanternPeople.svelte";
	import { authIcons, stateIcons, featureIcons } from "@autumnsgrove/prism/icons";
	import type { VisitingGrove } from "./types";

	interface Props {
		/** The grove being visited, if it is not the reader's own. */
		visiting: VisitingGrove | null;
	}

	let { visiting }: Props = $props();

	type Tab = "posts" | "people";
	let tab = $state<Tab>("posts");

	let unfollowError = $state("");
	let unfollowing = $state<string | null>(null);

	// onMount, not $effect: `load()` reads the store's own `loading` flag, so an
	// effect tracking it would re-trigger itself forever.
	onMount(() => {
		feedStore.load().then(() => feedStore.markRead());
	});

	// The visiting card used to hide itself when you were already friends with the
	// grove you were reading — and with the friends list gone, that left the panel
	// offering nothing at all on a friend's page (#1907). It now always appears; the
	// card states the relationship and offers the action that is still missing.
	let showVisitingCard = $derived(visiting !== null);

	async function unfollow(tenantId: string, groveName: string) {
		if (unfollowing) return;
		unfollowing = tenantId;
		unfollowError = "";

		const ok = await feedStore.unfollow(tenantId);
		if (!ok) unfollowError = `Could not unfollow ${groveName}. Try again.`;

		unfollowing = null;
	}

	function formatDate(seconds: number): string {
		return new Date(seconds * 1000).toLocaleDateString("en-US", {
			month: "short",
			day: "numeric",
		});
	}
</script>

<div class="following">
	<div class="following-header">
		<h3 class="following-title">
			Following
			{#if feedStore.unread > 0}
				<span class="unread-pill" aria-label="{feedStore.unread} new posts">{feedStore.unread}</span
				>
			{/if}
		</h3>
		<button
			type="button"
			class="icon-btn"
			onclick={() => lanternStore.setView("add-friends")}
			aria-label="Find groves to follow"
		>
			<authIcons.userPlus size={14} />
		</button>
	</div>

	{#if showVisitingCard && visiting}
		<LanternVisitingCard grove={visiting} />
	{/if}

	<div class="tabs" role="tablist" aria-label="Posts and people">
		<button
			type="button"
			role="tab"
			id="lantern-tab-posts"
			aria-selected={tab === "posts"}
			aria-controls="lantern-posts"
			class="tab"
			class:active={tab === "posts"}
			onclick={() => (tab = "posts")}
		>
			Posts
		</button>
		<button
			type="button"
			role="tab"
			id="lantern-tab-people"
			aria-selected={tab === "people"}
			aria-controls="lantern-people"
			class="tab"
			class:active={tab === "people"}
			onclick={() => (tab = "people")}
		>
			People
			{#if friendsStore.friends.length > 0}
				<span class="people-count">{friendsStore.friends.length}</span>
			{/if}
		</button>
	</div>

	{#if tab === "people"}
		<div id="lantern-people" role="tabpanel" aria-labelledby="lantern-tab-people">
			<LanternPeople />
		</div>
	{:else}
		<div id="lantern-posts" role="tabpanel" aria-labelledby="lantern-tab-posts">
			{#if feedStore.loading && !feedStore.hasEntries}
				<div class="following-status" role="status">
					<span class="spinner" aria-hidden="true"></span>
					Loading your feed…
				</div>
			{:else if feedStore.hasEntries}
				<ul class="feed-list">
					{#each feedStore.entries as entry (entry.id)}
						<li class="feed-row">
							<a href={entry.url} class="feed-link">
								<span class="feed-grove">{entry.tenantName}</span>
								<span class="feed-post">{entry.postTitle}</span>
								<span class="feed-date">{formatDate(entry.publishedAt)}</span>
							</a>
							<button
								type="button"
								class="unfollow-btn"
								disabled={unfollowing === entry.tenantId}
								onclick={() => unfollow(entry.tenantId, entry.tenantName)}
								aria-label="Unfollow {entry.tenantName} (also stops email)"
								title="Unfollow (also stops email)"
							>
								{#if unfollowing === entry.tenantId}
									<span class="spinner" aria-hidden="true"></span>
								{:else}
									<stateIcons.x size={13} />
								{/if}
							</button>
						</li>
					{/each}
				</ul>
			{:else}
				<div class="following-empty">
					<featureIcons.mailOpen size={20} aria-hidden="true" />
					<p>No grove is sending you email updates yet.</p>
					<p class="empty-hint">
						People you've added are in the People tab. Subscribe to a grove's email updates and
						their new posts show up here.
					</p>
					<button type="button" class="empty-link" onclick={() => (tab = "people")}>
						See who you know
					</button>
				</div>
			{/if}
		</div>
	{/if}

	{#if unfollowError}
		<p class="following-error" role="alert">{unfollowError}</p>
	{/if}
</div>

<style>
	.following {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		min-width: 0;
	}

	.following-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.25rem;
	}

	.following-title {
		font-size: 0.8125rem;
		font-weight: 600;
		color: hsl(var(--foreground));
		margin: 0;
		display: flex;
		align-items: center;
		gap: 0.375rem;
	}

	.unread-pill {
		font-size: 0.6875rem;
		font-weight: 600;
		padding: 0.0625rem 0.375rem;
		border-radius: 9999px;
		background: var(--grove-accent-25, rgba(0, 0, 0, 0.08));
		color: hsl(var(--foreground));
	}

	.tabs {
		display: flex;
		gap: 0.125rem;
		padding: 0.125rem;
		border-radius: 0.5rem;
		background: var(--grove-accent-6, rgba(0, 0, 0, 0.03));
	}

	.tab {
		flex: 1;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 0.3125rem;
		min-height: 32px;
		border: none;
		border-radius: 0.375rem;
		background: transparent;
		color: hsl(var(--foreground-muted));
		font-size: 0.75rem;
		font-weight: 500;
		cursor: pointer;
		transition:
			background 0.15s ease,
			color 0.15s ease;
	}

	.tab:hover {
		color: hsl(var(--foreground));
	}

	.tab.active {
		background: hsl(var(--background, 0 0% 100%));
		color: hsl(var(--foreground));
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
	}

	.people-count {
		font-size: 0.625rem;
		font-weight: 600;
		color: hsl(var(--foreground-muted));
	}

	.empty-link {
		margin-top: 0.5rem;
		border: none;
		background: transparent;
		color: hsl(var(--foreground));
		font-size: 0.75rem;
		text-decoration: underline;
		cursor: pointer;
	}

	.icon-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 44px;
		min-height: 44px;
		margin: -9px;
		border: none;
		border-radius: 0.375rem;
		background: transparent;
		color: hsl(var(--foreground-muted));
		cursor: pointer;
		transition: color 0.15s ease;
	}

	.icon-btn:hover {
		color: hsl(var(--foreground));
	}

	.feed-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.125rem;
		max-height: 15rem;
		overflow-y: auto;
	}

	.feed-row {
		display: flex;
		align-items: center;
		gap: 0.25rem;
	}

	.feed-link {
		flex: 1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 0.0625rem;
		padding: 0.375rem 0.5rem;
		border-radius: 0.375rem;
		text-decoration: none;
		color: hsl(var(--foreground));
	}

	.feed-link:hover {
		background: hsl(var(--surface-hover, 0 0% 96%));
	}

	.feed-grove {
		font-size: 0.6875rem;
		color: hsl(var(--foreground-muted));
		line-height: 1;
	}

	.feed-post {
		font-size: 0.8125rem;
		font-weight: 500;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.feed-date {
		font-size: 0.6875rem;
		color: hsl(var(--foreground-muted));
		line-height: 1;
	}

	.unfollow-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 44px;
		min-height: 44px;
		border: none;
		background: transparent;
		color: hsl(var(--foreground-muted));
		cursor: pointer;
		border-radius: 0.375rem;
	}

	.unfollow-btn:hover:not(:disabled) {
		color: hsl(var(--destructive, 0 84% 60%));
	}

	.unfollow-btn:disabled {
		cursor: wait;
		opacity: 0.6;
	}

	.following-empty {
		text-align: center;
		color: hsl(var(--foreground-muted));
		padding: 0.75rem 0.25rem;
	}

	.following-empty p {
		margin: 0.25rem 0 0;
		font-size: 0.8125rem;
	}

	.following-empty .empty-hint {
		font-size: 0.75rem;
	}

	.following-status {
		font-size: 0.8125rem;
		color: hsl(var(--foreground-muted));
		display: flex;
		align-items: center;
		gap: 0.375rem;
		padding: 0.5rem 0.25rem;
	}

	.following-error {
		margin: 0;
		font-size: 0.75rem;
		color: hsl(var(--destructive, 0 84% 60%));
	}

	.spinner {
		width: 13px;
		height: 13px;
		border: 2px solid currentColor;
		border-top-color: transparent;
		border-radius: 50%;
		animation: following-spin 0.6s linear infinite;
	}

	@keyframes following-spin {
		to {
			transform: rotate(360deg);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.spinner {
			animation: none;
		}
	}
</style>
