<script lang="ts">
	import '../app.css';
	import { page } from '$app/state';
	import { Logo } from '@autumnsgrove/lattice/ui/nature';
	import { Footer, ThemeToggle, MobileMenu, seasonStore, themeStore } from '@autumnsgrove/lattice/ui/chrome';
	import { GroveMessages, DemoBadge } from '@autumnsgrove/lattice/ui';
	import { navIcons, metricIcons, natureIcons, featureIcons } from '@autumnsgrove/prism/icons';
	import VineBackground from '@autumnsgrove/lattice/ui/components/nature/VineBackground.svelte';
	import type { NavItem, FooterLink } from '@autumnsgrove/lattice/ui/chrome';

	// Centralized external links to prevent drift
	const GROVE_LINKS = {
		HOME: 'https://grove.place',
		PRICING: 'https://grove.place/pricing',
		TERMS: 'https://grove.place/knowledge/legal/terms-of-service',
		PRIVACY: 'https://grove.place/knowledge/legal/privacy-policy'
	} as const;

	// Determine current step based on route
	let currentStep = $derived((() => {
		const path = page.url.pathname;
		if (path === '/') return 1;
		if (path === '/profile') return 2;
		if (path === '/verify-email') return 3;
		if (path === '/plans') return 4;
		if (path === '/checkout') return 5;
		if (path === '/success' || path === '/tour') return 6;
		return 1;
	})());

	const steps = [
		{ num: 1, label: 'Sign In' },
		{ num: 2, label: 'Profile' },
		{ num: 3, label: 'Verify' },
		{ num: 4, label: 'Plan' },
		{ num: 5, label: 'Payment' },
		{ num: 6, label: 'Done' }
	];

	let { children, data } = $props();

	// Mobile menu state
	let mobileMenuOpen = $state(false);

	// Toggle dark/light mode on logo click (matches engine Header pattern)
	function handleLogoClick() {
		themeStore.toggle();
	}

	// Plant-specific navigation (minimal for onboarding focus)
	const navItems: NavItem[] = [
		{ href: GROVE_LINKS.HOME, label: 'Back to Grove', icon: navIcons.arrowLeft, external: true },
		{ href: GROVE_LINKS.PRICING, label: 'Pricing', icon: metricIcons.handCoins, external: true }
	];

	// Mobile menu items (more comprehensive)
	const mobileNavItems: NavItem[] = [
		{ href: '/', label: 'Start', icon: navIcons.home },
		{ href: GROVE_LINKS.HOME, label: 'Back to Grove', icon: natureIcons.trees, external: true },
		{ href: GROVE_LINKS.PRICING, label: 'Pricing', icon: metricIcons.handCoins, external: true },
		{ href: GROVE_LINKS.TERMS, label: 'Terms', icon: featureIcons.fileText, external: true },
		{ href: GROVE_LINKS.PRIVACY, label: 'Privacy', icon: featureIcons.fileText, external: true }
	];

	// Plant onboarding doesn't need additional menu sections — empty arrays
	// override MobileMenu defaults (which are also empty for non-landing properties)
	const noResourceLinks: FooterLink[] = [];
	const noConnectLinks: FooterLink[] = [];
</script>

<svelte:head>
	<title>Welcome to Grove</title>
</svelte:head>

<div class="min-h-screen bg-page flex flex-col relative">
	<VineBackground />
	<!-- Unified Header -->
	<header class="sticky top-0 z-grove-sticky py-4 px-6 border-b border-default bg-surface/95 backdrop-blur-xs">
		<div class="max-w-4xl mx-auto flex items-center justify-between">
			<!-- Logo area -->
			<div class="flex items-center gap-3">
				<!-- Logo icon - clickable to toggle dark/light mode -->
				<button
					onclick={handleLogoClick}
					class="shrink-0 transition-transform hover:scale-110 active:scale-95"
					aria-label="Toggle dark or light theme"
					title="Toggle dark/light mode"
				>
					<Logo size="lg" season={seasonStore.current} />
				</button>

				<!-- Brand title - hidden on mobile -->
				<a
					href={GROVE_LINKS.HOME}
					class="hidden sm:block text-lg font-medium text-foreground hover:text-accent-muted transition-colors"
				>
					Grove
				</a>

				{#if data?.isDemoMode}
					<DemoBadge title="Demo mode is active — this signup is bypassing Google sign-in with a placeholder email" />
				{/if}
			</div>

			<!-- Desktop navigation + step indicator -->
			<div class="hidden md:flex items-center gap-6">
				<!-- Navigation links -->
				<nav class="flex items-center gap-4 text-sm font-sans">
					{#each navItems as item}
						{const Icon = $derived(item.icon)}
						<a
							href={item.href}
							target={item.external ? '_blank' : undefined}
							rel={item.external ? 'noopener noreferrer' : undefined}
							class="flex items-center gap-1.5 text-foreground-subtle hover:text-accent-muted transition-colors"
						>
							{#if Icon}
								<Icon class="w-4 h-4" />
							{/if}
							<span>{item.label}</span>
						</a>
					{/each}
				</nav>

				<!-- Step indicator (hidden on step 1) -->
				{#if currentStep > 1}
					<div class="flex items-center gap-1.5 pl-4 border-l border-default">
						{#each steps as step}
							<div
								class="w-2 h-2 rounded-full transition-all duration-300 {step.num === currentStep
									? 'bg-accent-muted scale-125'
									: step.num < currentStep
										? 'bg-accent-subtle'
										: 'bg-foreground-subtle/30'}"
								title={step.label}
							></div>
						{/each}
					</div>
				{/if}

				<ThemeToggle />
			</div>

			<!-- Mobile: Step indicator + Theme toggle + hamburger -->
			<div class="flex md:hidden items-center gap-2">
				<!-- Compact step indicator on mobile -->
				{#if currentStep > 1}
					<div class="flex items-center gap-1 mr-2">
						{#each steps as step}
							<div
								class="w-1.5 h-1.5 rounded-full transition-all {step.num === currentStep
									? 'bg-accent-muted scale-125'
									: step.num < currentStep
										? 'bg-accent-subtle'
										: 'bg-foreground-subtle/30'}"
							></div>
						{/each}
					</div>
				{/if}

				<ThemeToggle />
				<button
					onclick={() => (mobileMenuOpen = true)}
					class="p-2 -mr-2 text-foreground-subtle hover:text-foreground transition-colors rounded-lg hover:bg-surface-hover"
					aria-label="Open menu"
				>
					<navIcons.menu class="w-5 h-5" />
				</button>
			</div>
		</div>
	</header>

	<!-- Mobile menu overlay -->
	<MobileMenu
		bind:open={mobileMenuOpen}
		onClose={() => (mobileMenuOpen = false)}
		navItems={mobileNavItems}
		resourceLinks={noResourceLinks}
		connectLinks={noConnectLinks}
	/>

	<!-- Main content -->
	<main class="flex-1 max-w-2xl mx-auto w-full px-4 py-8 md:py-12">
		{#if data?.messages?.length}
			<GroveMessages messages={data.messages} centered={true} />
		{/if}
		{#if data?.loadError}
			<div class="p-4 mb-6 rounded-lg bg-warning-bg dark:bg-warning-bg/20 border border-warning dark:border-warning text-warning dark:text-warning text-sm text-center">
				Something went wrong loading your session. Please refresh the page.
			</div>
		{/if}
		{@render children()}
	</main>

	<Footer />
</div>
