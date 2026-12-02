<script lang="ts">
	import GlassCard from "@autumnsgrove/lattice/ui/components/ui/GlassCard.svelte";
	import Button from "@autumnsgrove/lattice/ui/components/ui/Button.svelte";
	import { formatBytes } from "@autumnsgrove/lattice/utils/format";
	import { actionIcons, featureIcons, metricIcons, stateIcons } from "@autumnsgrove/prism/icons";

	let { data } = $props();

	const exportId = $derived(data.export.id);
	const ready = $derived(data.export.status === "complete");
	const downloadUrl = $derived(`/api/export/${exportId}/download`);
	// Three honest states for the ready email: it went, it did not, or nobody asked
	// for one. "Check your email" is only true in the first.
	const emailFailed = $derived(!!data.export.notificationError);
	const emailSent = $derived(!!data.export.notifiedAt);
	const wantedEmail = $derived(data.export.deliveryMethod === "email");

	function formatDate(dateValue: string | null): string {
		if (!dateValue) return "—";
		return new Date(dateValue).toLocaleDateString("en-US", {
			month: "short",
			day: "numeric",
			year: "numeric",
		});
	}

	const itemLine = $derived(() => {
		const counts = data.export.itemCounts;
		if (!counts) return null;
		const parts = [`${counts.posts} posts`, `${counts.pages} pages`];
		if (data.export.includeImages) parts.push(`${counts.images} images`);
		return parts.join(" · ");
	});
</script>

<svelte:head>
	<title>
		{ready ? "Your export is ready" : "Your export"} - Grove
	</title>
</svelte:head>

<div class="export-page">
	<a href="/arbor/export" class="back-link">← Back to exports</a>

	<header class="page-header">
		<h1>
			<featureIcons.archive class="header-icon" aria-hidden="true" />
			{ready ? "Your export is ready" : "Your export"}
		</h1>
		<p class="page-description">
			{#if ready}
				Everything on your site, packed and waiting. Take it anywhere.
			{:else if data.export.status === "expired"}
				This export has expired. Your content is still here — start a new one from the exports page.
			{:else if data.export.status === "failed"}
				This export didn't finish. Your content is safe; nothing was lost.
			{:else}
				Still packing. You can leave this page — it keeps going.
			{/if}
		</p>
	</header>

	<GlassCard variant="default">
		{#if ready}
			<div class="facts">
				<div class="fact">
					<featureIcons.package class="fact-icon" aria-hidden="true" />
					<div>
						<span class="fact-label">Size</span>
						<span class="fact-value">{formatBytes(data.export.fileSize ?? 0)}</span>
					</div>
				</div>

				{#if itemLine()}
					<div class="fact">
						<actionIcons.download class="fact-icon" aria-hidden="true" />
						<div>
							<span class="fact-label">Inside</span>
							<span class="fact-value">{itemLine()}</span>
						</div>
					</div>
				{/if}

				<div class="fact">
					<metricIcons.clock class="fact-icon" aria-hidden="true" />
					<div>
						<span class="fact-label">Packed</span>
						<span class="fact-value">{formatDate(data.export.completedAt)}</span>
					</div>
				</div>
			</div>

			<Button variant="primary" href={downloadUrl}
				><actionIcons.download class="btn-icon" aria-hidden="true" />
				Download the zip</Button
			>

			{#if data.export.expiresAt}
				<p class="note">Available until {formatDate(data.export.expiresAt)}.</p>
			{/if}

			{#if wantedEmail && emailFailed}
				<div class="state-banner" role="alert">
					<stateIcons.warning class="state-icon" aria-hidden="true" />
					<span
						>The archive is ready and yours to download, but the email didn't go out. Use
						the button above — nothing is missing.</span
					>
				</div>
			{:else if wantedEmail && emailSent}
				<p class="note">We emailed the link to you as well.</p>
			{/if}
		{:else if data.export.status === "expired"}
			<div class="state-banner">
				<metricIcons.clock class="state-icon" aria-hidden="true" />
				<span
					>The archive was deleted after its week was up. Start a fresh export whenever you like.</span
				>
			</div>
			<Button variant="secondary" href="/arbor/export">Start a new export</Button>
		{:else if data.export.status === "failed"}
			<div class="state-banner" role="alert">
				<stateIcons.warning class="state-icon" aria-hidden="true" />
				<span>Something went wrong while packing this one. Please try again.</span>
			</div>
			<Button variant="secondary" href="/arbor/export">Start a new export</Button>
		{:else}
			<div
				class="progress-bar-container"
				role="progressbar"
				aria-valuenow={data.export.progress}
				aria-valuemin={0}
				aria-valuemax={100}
				aria-label="Export progress"
			>
				<div class="progress-bar-fill" style="width: {data.export.progress}%"></div>
			</div>
			<p class="note">
				{data.export.progress}% — {wantedEmail
					? "you'll get an email when it's ready."
					: "it'll be waiting here when it's done."}
			</p>
			<Button variant="secondary" href="/arbor/export">Watch it on the exports page</Button>
		{/if}
	</GlassCard>
</div>

<style>
	.export-page {
		max-width: 720px;
	}

	.back-link {
		display: inline-block;
		margin-bottom: 1rem;
		font-size: 0.85rem;
		color: var(--color-text-muted);
		text-decoration: none;
	}

	.back-link:hover {
		color: var(--color-primary);
	}

	.page-header {
		margin-bottom: 1.5rem;
	}

	.page-header h1 {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		margin: 0 0 0.5rem 0;
		font-size: 1.5rem;
	}

	:global(.header-icon) {
		width: 1.5rem;
		height: 1.5rem;
		color: var(--color-primary);
	}

	.page-description {
		margin: 0;
		color: var(--color-text-muted);
		font-size: 0.95rem;
		line-height: 1.5;
	}

	.facts {
		display: flex;
		flex-wrap: wrap;
		gap: 1.5rem;
		margin-bottom: 1.5rem;
	}

	.fact {
		display: flex;
		align-items: center;
		gap: 0.625rem;
	}

	:global(.fact-icon) {
		width: 1.125rem;
		height: 1.125rem;
		color: var(--color-text-muted);
	}

	.fact-label {
		display: block;
		font-size: 0.75rem;
		color: var(--color-text-muted);
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}

	.fact-value {
		display: block;
		font-size: 0.95rem;
		color: var(--color-text);
	}

	.note {
		margin: 0.75rem 0 0 0;
		font-size: 0.85rem;
		color: var(--color-text-muted);
	}

	.state-banner {
		display: flex;
		align-items: center;
		gap: 0.625rem;
		margin-bottom: 1.25rem;
		font-size: 0.9rem;
		color: var(--color-text-muted);
	}

	:global(.state-icon) {
		width: 1.125rem;
		height: 1.125rem;
		flex-shrink: 0;
	}

	.progress-bar-container {
		width: 100%;
		height: 8px;
		margin-bottom: 0.5rem;
		background: var(--grove-overlay-12);
		border-radius: 4px;
		overflow: hidden;
	}

	.progress-bar-fill {
		height: 100%;
		background: var(--color-primary);
		border-radius: 4px;
		transition: width 0.5s ease;
	}

	@media (prefers-reduced-motion: reduce) {
		.progress-bar-fill {
			transition: none;
		}
	}
</style>
