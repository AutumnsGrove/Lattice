<script lang="ts">
	import { GlassCard } from '@autumnsgrove/lattice/ui';
	import { stateIcons, navIcons, featureIcons, authIcons } from '@autumnsgrove/prism/icons';
	import { TIERS, PAID_TIERS, type PaidTierKey } from '@autumnsgrove/lattice/platform/config';

	let { data } = $props();

	let isLoading = $state(false);
	let error = $state<string | null>(null);
	let confirmed = $state(false);

	// Plan info derived from unified tier config
	const planNames: Record<string, string> = Object.fromEntries(
		PAID_TIERS.map((key) => [key, TIERS[key].display.name])
	);

	const planPrices: Record<string, { monthly: number; yearly: number }> = Object.fromEntries(
		PAID_TIERS.map((key) => [
			key,
			{
				monthly: TIERS[key].pricing.monthlyPrice,
				yearly: TIERS[key].pricing.yearlyPrice
			}
		])
	);

	let planName = $derived(
		data.onboarding?.planSelected
			? planNames[data.onboarding.planSelected] || data.onboarding.planSelected
			: ''
	);
	let billingCycle = $derived(data.onboarding?.billingCycle || 'monthly');
	let price = $derived(
		data.onboarding?.planSelected
			? billingCycle === 'yearly'
				? (planPrices[data.onboarding.planSelected]?.yearly / 12).toFixed(2)
				: planPrices[data.onboarding.planSelected]?.monthly
			: 0
	);

	// Create checkout session and redirect — only runs once the user explicitly
	// confirms below. Plan selection on /plans is a separate act from paying;
	// this is the actual "I want to pay" moment.
	async function goToCheckout() {
		if (confirmed) return;
		confirmed = true;
		isLoading = true;

		// Safety net: if redirect hasn't happened in 15s, stop the spinner
		const timeout = setTimeout(() => {
			if (isLoading) {
				error = 'Checkout is taking longer than expected. Please go back and try again.';
				isLoading = false;
			}
		}, 15000);

		try {
			const res = await fetch('/checkout', { // csrf-ok
				method: 'POST',
				headers: { 'Content-Type': 'application/json' }
			});

			const result = (await res.json()) as {
				url?: string;
				error?: string;
				comped?: boolean;
				redirectUrl?: string;
			};

			if (result.comped && result.redirectUrl) {
				// User has a comped invite - redirect to comped welcome page
				window.location.href = result.redirectUrl;
			} else if (result.url) {
				// Redirect to Stripe Checkout
				window.location.href = result.url;
			} else if (result.error) {
				error = result.error;
				isLoading = false;
				confirmed = false;
			} else {
				error = "Checkout couldn't be initialized. Please go back and try again.";
				isLoading = false;
				confirmed = false;
			}
		} catch (err) {
			error = 'Unable to initialize checkout. Please try again.';
			isLoading = false;
			confirmed = false;
		} finally {
			clearTimeout(timeout);
		}
	}
</script>

<div class="animate-fade-in">
	<!-- Back navigation (hidden only mid-redirect, once payment is actually underway) -->
	{#if !isLoading || error}
		<div class="flex items-center gap-2 mb-6">
			<a
				href="/plans"
				class="inline-flex items-center gap-1.5 text-sm text-foreground-muted hover:text-foreground transition-colors"
			>
				<navIcons.arrowLeft size={16} />
				Change plan
			</a>
		</div>
	{/if}

	<!-- Header -->
	<div class="text-center mb-8">
		<h1 class="text-2xl md:text-3xl font-medium text-foreground mb-2">One last step</h1>
		<p class="text-foreground-muted">Almost there — your blog is just around the corner.</p>
	</div>

	<!-- Order summary -->
	<GlassCard variant="frosted" class="max-w-md mx-auto mb-8">
		<h2 class="font-medium text-foreground mb-4">What you're planting</h2>

		<div class="flex justify-between items-center py-3 border-b border-border/40">
			<div>
				<p class="font-medium text-foreground">{planName}</p>
				<p class="text-sm text-foreground-muted">
					{billingCycle === 'yearly' ? 'Billed yearly' : 'Billed monthly'}
				</p>
			</div>
			<div class="text-right">
				<p class="font-medium text-foreground">${price}/mo</p>
				{#if billingCycle === 'yearly'}
					<p class="text-xs text-success">Save 15%</p>
				{/if}
			</div>
		</div>

		<div class="flex justify-between items-center py-3">
			<p class="font-medium text-foreground">Today</p>
			<p class="text-2xl font-semibold text-foreground">$0.00</p>
		</div>

		<p class="text-xs text-foreground-subtle mt-2">
			Full refund within 14 days if you change your mind.
		</p>
	</GlassCard>

	<!-- Confirm / Loading / Error -->
	{#if isLoading}
		<div class="text-center">
			<GlassCard variant="default" class="inline-flex items-center gap-3">
				<stateIcons.loader size={24} class="animate-spin text-primary" />
				<span class="text-foreground">Taking you to secure checkout...</span>
			</GlassCard>
		</div>
	{:else if !error}
		<div class="max-w-md mx-auto">
			<button onclick={goToCheckout} class="btn-primary w-full">
				Continue to secure payment
			</button>
		</div>
	{:else if error}
		<div class="max-w-md mx-auto">
			<div class="p-4 rounded-lg bg-error-bg border border-error text-error text-sm mb-4">
				{error}
			</div>
			<a href="/plans" class="btn-secondary w-full text-center block">
				← Back to Plans
			</a>
		</div>
	{/if}

	<!-- Security badges -->
	<div class="flex items-center justify-center gap-6 mt-8">
		<div class="flex items-center gap-2 text-sm px-4 py-2 rounded-lg bg-white/50 dark:bg-bark-800/30 backdrop-blur-xs border border-border/40 text-foreground-subtle">
			<authIcons.shieldCheck size={18} />
			<span>Secure checkout</span>
		</div>
		<div class="flex items-center gap-2 text-sm px-4 py-2 rounded-lg bg-white/50 dark:bg-bark-800/30 backdrop-blur-xs border border-border/40 text-foreground-subtle">
			<featureIcons.creditCard size={18} />
			<span>Powered by Stripe</span>
		</div>
	</div>
</div>
