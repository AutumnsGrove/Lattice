<!--
	LanternPeople — everyone this reader knows, in one list (#1907).

	The panel used to have two columns: friends, and the feed. #1906 replaced the
	friends column with the feed on a ruling that read "the feed replaces friends",
	and a reader with two friendships and no subscriptions saw "you're not following
	anyone yet" — invisible, which reads as deleted.

	So: one list, one row per grove, and a marker for each relationship it has with
	you. Friendship and the email subscription are genuinely different things —
	`friends` is keyed on `user_id`, `subscriptions` on `user_id` + `target_tenant_id`
	— and the row says which ones are true. A friend whose posts will not appear in
	the feed says so, in words, on the row.
-->
<script lang="ts">
	import { onMount } from "svelte";
	import { friendsStore } from "$lib/ui/stores/friends.svelte";
	import { subscriptionsStore } from "$lib/ui/stores/subscriptions.svelte";
	import { lanternStore } from "$lib/ui/stores/lantern.svelte";
	import { buildGroveHref } from "$lib/ui/stores/wanderer.svelte";
	import { authIcons, featureIcons, stateIcons } from "@autumnsgrove/prism/icons";
	import { api } from "$lib/utils/api";

	interface Person {
		tenantId: string;
		name: string;
		subdomain: string;
		friend: boolean;
		subscribed: boolean;
	}

	let busy = $state<string | null>(null);
	let error = $state("");

	onMount(() => {
		// Friends load eagerly for signed-in readers; subscriptions need asking for,
		// because until now nothing needed the whole list.
		if (!subscriptionsStore.grovesLoaded) subscriptionsStore.loadGroves();
	});

	/**
	 * Both relationships, joined by grove.
	 *
	 * A grove can be in either list or both, and it appears exactly once: two rows
	 * for one person would make the reader choose which half of a relationship to
	 * look at.
	 */
	let people = $derived.by((): Person[] => {
		const byTenant = new Map<string, Person>();

		for (const friend of friendsStore.friends) {
			byTenant.set(friend.tenantId, {
				tenantId: friend.tenantId,
				name: friend.name,
				subdomain: friend.subdomain,
				friend: true,
				subscribed: false,
			});
		}

		for (const grove of subscriptionsStore.groves) {
			const existing = byTenant.get(grove.tenantId);
			if (existing) {
				existing.subscribed = true;
				continue;
			}
			byTenant.set(grove.tenantId, {
				tenantId: grove.tenantId,
				name: grove.name,
				subdomain: grove.subdomain,
				friend: false,
				subscribed: true,
			});
		}

		// Two relationships first — those are the people a reader actually has a
		// two-way connection with — then by name, so the list does not reshuffle
		// every time someone subscribes.
		return [...byTenant.values()].sort((a, b) => {
			const weight = (person: Person) => (person.friend ? 2 : 0) + (person.subscribed ? 1 : 0);
			return weight(b) - weight(a) || a.name.localeCompare(b.name);
		});
	});

	let loading = $derived(friendsStore.loading || !subscriptionsStore.grovesLoaded);
	let empty = $derived(!loading && people.length === 0);

	async function toggleSubscription(person: Person) {
		if (busy) return;
		busy = person.tenantId;
		error = "";

		const ok = person.subscribed
			? await subscriptionsStore.unsubscribe(person.tenantId)
			: await subscriptionsStore.subscribe(person.tenantId);

		if (ok) {
			subscriptionsStore.syncGrove(
				{
					tenantId: person.tenantId,
					name: person.name,
					subdomain: person.subdomain,
					subscribedAt: Math.floor(Date.now() / 1000),
				},
				!person.subscribed,
			);
		} else {
			error = person.subscribed
				? `Could not unsubscribe from ${person.name}. Try again.`
				: `Could not subscribe to ${person.name}. Try again.`;
		}

		busy = null;
	}

	async function removeFriend(person: Person) {
		if (busy) return;
		busy = person.tenantId;
		error = "";

		try {
			await api.delete(`/api/friends/${person.tenantId}`);
			friendsStore.removeFriend(person.tenantId);
		} catch {
			error = `Could not remove ${person.name}. Try again.`;
		} finally {
			busy = null;
		}
	}
</script>

<div class="people">
	{#if loading}
		<div class="people-status" role="status">
			<span class="spinner" aria-hidden="true"></span>
			Loading the people you know…
		</div>
	{:else if empty}
		<div class="people-empty">
			<authIcons.users size={20} aria-hidden="true" />
			<p>No one here yet.</p>
			<p class="empty-hint">
				Add a friend from their grove, or subscribe to a grove's email updates and they'll appear
				here.
			</p>
			<button type="button" class="empty-cta" onclick={() => lanternStore.setView("add-friends")}>
				<authIcons.userPlus size={14} aria-hidden="true" />
				Find groves
			</button>
		</div>
	{:else}
		<ul class="people-list">
			{#each people as person (person.tenantId)}
				<li class="person-row">
					<!-- The name is the row. A narrow column, two icon buttons and a hint
					     phrase sharing one line is how the names disappeared (#1921). -->
					<div class="person-main">
						<a
							href={buildGroveHref(person.subdomain)}
							class="person-link"
							target="_blank"
							rel="noopener noreferrer"
							title="{person.name} · {person.subdomain}.grove.place"
						>
							<span class="person-name">{person.name}</span>
							<span class="person-host">{person.subdomain}.grove.place</span>
						</a>

						<div class="person-actions">
							{#if person.subscribed}
								<button
									type="button"
									class="person-btn"
									disabled={busy === person.tenantId}
									onclick={() => toggleSubscription(person)}
									aria-label="Unsubscribe from {person.name} (also stops email)"
									title="Unsubscribe (also stops email)"
								>
									{#if busy === person.tenantId}
										<span class="spinner" aria-hidden="true"></span>
									{:else}
										<stateIcons.x size={13} />
									{/if}
								</button>
							{:else}
								<button
									type="button"
									class="person-btn person-btn-add"
									disabled={busy === person.tenantId}
									onclick={() => toggleSubscription(person)}
									aria-label="Subscribe to {person.name}'s email updates"
									title="Subscribe"
								>
									{#if busy === person.tenantId}
										<span class="spinner" aria-hidden="true"></span>
									{:else}
										<featureIcons.mail size={13} />
									{/if}
								</button>
							{/if}
							{#if person.friend}
								<button
									type="button"
									class="person-btn"
									disabled={busy === person.tenantId}
									onclick={() => removeFriend(person)}
									aria-label="Remove {person.name} as a friend"
									title="Remove friend"
								>
									<authIcons.userMinus size={13} />
								</button>
							{/if}
						</div>
					</div>

					<div class="person-meta">
						{#if person.friend}
							<span class="marker marker-friend">
								<authIcons.users size={10} aria-hidden="true" />
								friend
							</span>
						{/if}
						{#if person.subscribed}
							<span class="marker marker-subscribed">
								<featureIcons.mail size={10} aria-hidden="true" />
								subscribed
							</span>
						{:else}
							<!-- The reason this list exists (#1907): a friend whose posts never
							     reach the feed has to say so where the name can still be read. -->
							<span class="marker marker-quiet">their posts aren't in your feed yet</span>
						{/if}
					</div>
				</li>
			{/each}
		</ul>
	{/if}

	{#if error}
		<p class="people-error" role="alert">{error}</p>
	{/if}
</div>

<style>
	.people {
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		min-width: 0;
	}

	.people-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		max-height: 15rem;
		overflow-y: auto;
	}

	/* The row is two lines, not one squeezed line: the name gets the whole width
	   above, and the relationship and its buttons live beneath it. */
	.person-row {
		display: flex;
		flex-direction: column;
		gap: 0.125rem;
		padding: 0.375rem 0.5rem;
		border-radius: 0.375rem;
	}

	.person-main {
		display: flex;
		align-items: center;
		gap: 0.25rem;
	}

	.person-meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem;
	}

	.person-row:hover {
		background: hsl(var(--surface-hover, 0 0% 96%));
	}

	.person-link {
		flex: 1;
		/* 4.5rem is the floor the name keeps even with two buttons beside it, so a
		   look at the list always says who is in it (#1921). */
		min-width: 4.5rem;
		display: flex;
		flex-direction: column;
		gap: 0.125rem;
		text-decoration: none;
		color: hsl(var(--foreground));
		border-radius: 0.375rem;
	}

	.person-name {
		font-size: 0.8125rem;
		font-weight: 500;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.person-host {
		font-size: 0.6875rem;
		color: hsl(var(--foreground-muted));
		line-height: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.marker {
		display: inline-flex;
		align-items: center;
		gap: 0.1875rem;
		font-size: 0.625rem;
		line-height: 1;
		padding: 0.125rem 0.3125rem;
		border-radius: 9999px;
		text-transform: lowercase;
	}

	.marker-friend {
		background: var(--grove-accent-15, rgba(0, 0, 0, 0.06));
		color: hsl(var(--foreground));
	}

	.marker-subscribed {
		background: var(--grove-accent-25, rgba(0, 0, 0, 0.08));
		color: hsl(var(--foreground));
	}

	.person-actions {
		display: flex;
		align-items: center;
		gap: 0.125rem;
		flex-shrink: 0;
	}

	/* Not a pill: an explanation is not a state, and it must not be mistaken for
	   one. Quiet, small, and underneath the name it belongs to. */
	.marker-quiet {
		font-size: 0.625rem;
		color: hsl(var(--foreground-muted));
		line-height: 1.3;
		padding: 0;
	}

	.person-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 32px;
		min-height: 32px;
		border: none;
		background: transparent;
		color: hsl(var(--foreground-muted));
		cursor: pointer;
		border-radius: 0.375rem;
	}

	.person-btn:hover:not(:disabled) {
		color: hsl(var(--foreground));
	}

	.person-btn:disabled {
		cursor: wait;
		opacity: 0.6;
	}

	.people-empty {
		text-align: center;
		color: hsl(var(--foreground-muted));
		padding: 0.75rem 0.25rem;
	}

	.people-empty p {
		margin: 0.25rem 0 0;
		font-size: 0.8125rem;
	}

	.people-empty .empty-hint {
		font-size: 0.75rem;
	}

	.empty-cta {
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
		margin-top: 0.5rem;
		padding: 0.3125rem 0.625rem;
		border: 1px solid var(--grove-accent-25, rgba(0, 0, 0, 0.1));
		border-radius: 0.375rem;
		background: transparent;
		color: hsl(var(--foreground));
		font-size: 0.75rem;
		cursor: pointer;
	}

	.empty-cta:hover {
		background: var(--grove-accent-6, rgba(0, 0, 0, 0.03));
	}

	.people-status {
		font-size: 0.8125rem;
		color: hsl(var(--foreground-muted));
		display: flex;
		align-items: center;
		gap: 0.375rem;
		padding: 0.5rem 0.25rem;
	}

	.people-error {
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
		animation: people-spin 0.6s linear infinite;
	}

	@keyframes people-spin {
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
