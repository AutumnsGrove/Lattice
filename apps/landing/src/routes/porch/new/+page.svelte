<script lang="ts">
	import { enhance } from "$app/forms";
	import { page } from "$app/state";
	import { GlassCard } from "@autumnsgrove/lattice/ui";
	import { TurnstileWidget } from "@autumnsgrove/lattice/ui/forms";
	import Header from "#lib/components/Header.svelte";
	import { seasonStore } from "@autumnsgrove/lattice/ui/chrome";
	import Footer from "#lib/components/Footer.svelte";
	import { Logo } from "@autumnsgrove/lattice/ui/nature";
	import {
		DEFAULT_PORCH_CATEGORY,
		PORCH_CATEGORIES,
		isPorchCategory,
		type PorchCategory,
	} from "@autumnsgrove/lattice/platform/config";
	import {
		metricIcons,
		chromeIcons,
		authIcons,
		stateIcons,
		actionIcons,
	} from "@autumnsgrove/prism/icons";
	const CreditCard = metricIcons.creditCard;
	const Wrench = chromeIcons.toolbox;
	const User = authIcons.user;
	const ShieldOff = authIcons.shieldOff;
	const Hand = actionIcons.hand;
	const Upload = actionIcons.upload;
	const HelpCircle = stateIcons.help;
	import type { ActionData, PageData } from "./$types";

	let { data, form }: { data: PageData; form: ActionData } = $props();

	/**
	 * A deep link can arrive pre-filled — a suspended grove, a blocked sign-in, a
	 * refused upload all land here with what they already know. Everything is
	 * plain text in a form field: the visitor can edit or delete it, and it is a
	 * hint for a human, never a claim about who they are.
	 */
	const params = page.url.searchParams;
	const prefilled = (key: string, maxLength: number): string =>
		(params.get(key) ?? "").slice(0, maxLength);
	const prefilledCategory = params.get("category");

	// Pre-fill from authenticated user
	// svelte-ignore state_referenced_locally
	let name = $state(data.user?.name || prefilled("name", 100));
	// svelte-ignore state_referenced_locally
	let email = $state(data.user?.email || prefilled("email", 254));
	let subject = $state(prefilled("subject", 200));
	let message = $state(prefilled("message", 5000));
	let category = $state<PorchCategory>(
		isPorchCategory(prefilledCategory) ? prefilledCategory : DEFAULT_PORCH_CATEGORY,
	);
	let turnstileToken = $state<string | null>(null);
	let submitting = $state(false);

	function handleTurnstileVerify(token: string) {
		turnstileToken = token;
	}

	const charCount = $derived(message.length);
	const isValidLength = $derived(charCount >= 10 && charCount <= 5000);
	const hasEmail = $derived(email.trim().length > 0);

	/** Icons stay app-side; the categories themselves come from one registry. */
	const categoryIcons: Record<PorchCategory, typeof CreditCard> = {
		billing: CreditCard,
		technical: Wrench,
		account: User,
		uploads: Upload,
		appeal: ShieldOff,
		hello: Hand,
		other: HelpCircle,
	};

	const categories = PORCH_CATEGORIES.map((cat) => ({ ...cat, icon: categoryIcons[cat.id] }));
</script>

<svelte:head>
	<title>Start a Visit - The Porch</title>
	<meta
		name="description"
		content="Start a support conversation with Grove. Tell us what's going on and we'll help you figure it out."
	/>
</svelte:head>

<Header user={data.user} />

<main class="min-h-screen py-12 px-4">
	<div class="max-w-2xl mx-auto">
		<!-- Page Header -->
		<div class="text-center mb-8">
			<div class="inline-block mb-6">
				<Logo class="w-16 h-16" season={seasonStore.current} />
			</div>
			<h1 class="text-3xl font-serif text-foreground mb-3">Start a Visit</h1>
			<p class="text-lg text-foreground-muted font-sans max-w-xl mx-auto">
				Tell me what's going on. I'll get back to you as soon as I can.
			</p>
		</div>

		<!-- Success Message -->
		{#if form?.success && form?.visitNumber}
			<div role="status" aria-live="polite">
				<GlassCard
					class="mb-6 bg-success-bg/80 dark:bg-success-bg/20 border-success dark:border-success/50"
				>
					<div class="flex items-start gap-4">
						<div
							class="w-10 h-10 bg-success-bg dark:bg-success-bg/30 rounded-lg flex items-center justify-center text-success dark:text-success shrink-0"
						>
							<svg class="w-6 h-6" viewBox="0 0 20 20" fill="currentColor">
								<path
									fill-rule="evenodd"
									d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.857-9.809a.75.75 0 00-1.214-.882l-3.483 4.79-1.88-1.88a.75.75 0 10-1.06 1.061l2.5 2.5a.75.75 0 001.137-.089l4-5.5z"
									clip-rule="evenodd"
								/>
							</svg>
						</div>
						<div class="flex-1">
							<h2 class="text-lg font-serif text-success dark:text-success mb-1">Visit started!</h2>
							<p class="text-sm text-success dark:text-success font-sans mb-2">
								Your visit number is <strong>{form.visitNumber}</strong>. I'll get back to you soon.
							</p>
							<p class="text-sm text-success dark:text-success font-sans">
								You'll receive an email confirmation shortly.
								{#if data.user}
									<a href="/porch/visits" class="underline hover:no-underline">View your visits</a>
								{/if}
							</p>
						</div>
					</div>
				</GlassCard>
			</div>
		{/if}

		<!-- Error Message -->
		{#if form?.error}
			<div role="alert">
				<GlassCard
					class="mb-6 bg-error-bg/80 dark:bg-error-bg/20 border-error dark:border-error/50"
				>
					<div class="flex items-start gap-4">
						<div
							class="w-10 h-10 bg-error-bg dark:bg-error-bg/30 rounded-lg flex items-center justify-center text-error dark:text-error shrink-0"
						>
							<svg class="w-6 h-6" viewBox="0 0 20 20" fill="currentColor">
								<path
									fill-rule="evenodd"
									d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.28 7.22a.75.75 0 00-1.06 1.06L8.94 10l-1.72 1.72a.75.75 0 101.06 1.06L10 11.06l1.72 1.72a.75.75 0 101.06-1.06L11.06 10l1.72-1.72a.75.75 0 00-1.06-1.06L10 8.94 8.28 7.22z"
									clip-rule="evenodd"
								/>
							</svg>
						</div>
						<div class="flex-1">
							<p class="text-sm text-error dark:text-error font-sans">{form.error}</p>
						</div>
					</div>
				</GlassCard>
			</div>
		{/if}

		<!-- Visit Form -->
		{#if !form?.success}
			<GlassCard>
				<form
					method="POST"
					action="?/submit"
					{@attach enhance(() => {
						submitting = true;
						return async ({ update }) => {
							await update();
							submitting = false;
						};
					})}
				>
					<!-- Category Selection -->
					<fieldset class="mb-6">
						<legend class="block text-sm font-sans font-medium text-foreground mb-3">
							What's this about?
						</legend>
						<div class="grid grid-cols-2 sm:grid-cols-3 gap-2">
							{#each categories as cat}
								<button
									type="button"
									onclick={() => (category = cat.id)}
									aria-pressed={category === cat.id}
									class="p-3 rounded-lg border transition-all text-left {category === cat.id
										? 'border-primary bg-primary/10 text-primary dark:bg-primary/20 dark:text-primary dark:border-primary'
										: 'border-border bg-white/50 text-foreground/70 hover:border-border dark:border-cream-300 dark:bg-cream-200/50 dark:hover:border-cream-400'}"
									disabled={submitting}
								>
									<cat.icon class="w-5 h-5 mb-1" />
									<span class="block text-sm font-medium">{cat.label}</span>
									<span class="block text-xs opacity-70">{cat.description}</span>
								</button>
							{/each}
						</div>
						<input type="hidden" name="category" value={category} />
					</fieldset>

					<!-- Name -->
					<div class="mb-5">
						<label for="name" class="block text-sm font-sans font-medium text-foreground mb-2">
							Name <span class="text-foreground/40 font-normal">(optional)</span>
						</label>
						<input
							type="text"
							id="name"
							name="name"
							bind:value={name}
							placeholder="How should I address you?"
							class="w-full px-4 py-3 rounded-lg border border-border dark:border-cream-300 bg-white/50 dark:bg-cream-200/50 text-foreground placeholder-foreground/40 focus:outline-hidden focus:ring-2 focus:ring-primary focus:border-transparent font-sans transition-all"
							disabled={submitting}
						/>
					</div>

					<!-- Email -->
					<div class="mb-5">
						<label for="email" class="block text-sm font-sans font-medium text-foreground mb-2">
							Email <span class="text-error dark:text-error">*</span>
						</label>
						<input
							type="email"
							id="email"
							name="email"
							bind:value={email}
							placeholder="your.email@example.com"
							required
							aria-required="true"
							class="w-full px-4 py-3 rounded-lg border border-border dark:border-cream-300 bg-white/50 dark:bg-cream-200/50 text-foreground placeholder-foreground/40 focus:outline-hidden focus:ring-2 focus:ring-primary focus:border-transparent font-sans transition-all"
							disabled={submitting}
						/>
						<p class="text-xs text-foreground/50 mt-1 font-sans">So I can get back to you</p>
					</div>

					<!-- Subject -->
					<div class="mb-5">
						<label for="subject" class="block text-sm font-sans font-medium text-foreground mb-2">
							Subject <span class="text-error dark:text-error">*</span>
						</label>
						<input
							type="text"
							id="subject"
							name="subject"
							bind:value={subject}
							placeholder="Brief summary of what's going on"
							required
							aria-required="true"
							class="w-full px-4 py-3 rounded-lg border border-border dark:border-cream-300 bg-white/50 dark:bg-cream-200/50 text-foreground placeholder-foreground/40 focus:outline-hidden focus:ring-2 focus:ring-primary focus:border-transparent font-sans transition-all"
							disabled={submitting}
						/>
					</div>

					<!-- Message -->
					<div class="mb-5">
						<label for="message" class="block text-sm font-sans font-medium text-foreground mb-2">
							What's going on? <span class="text-error dark:text-error">*</span>
						</label>
						<textarea
							id="message"
							name="message"
							bind:value={message}
							placeholder="Share the details. The more context you give me, the better I can help."
							rows="6"
							required
							aria-required="true"
							minlength="10"
							maxlength="5000"
							class="w-full px-4 py-3 rounded-lg border border-border dark:border-cream-300 bg-white/50 dark:bg-cream-200/50 text-foreground placeholder-foreground/40 focus:outline-hidden focus:ring-2 focus:ring-primary focus:border-transparent font-sans transition-all resize-y"
							disabled={submitting}
						></textarea>
						<div class="flex justify-between items-center mt-2 text-xs font-sans">
							<span class="text-foreground/50">At least 10 characters</span>
							<span
								class={isValidLength
									? "text-primary dark:text-primary"
									: charCount > 5000
										? "text-error dark:text-error"
										: "text-foreground/50"}
							>
								{charCount}/5000
							</span>
						</div>
					</div>

					<!-- Turnstile (only for guests) -->
					{#if !data.user}
						<div class="mb-6">
							<TurnstileWidget siteKey={data.turnstileKey} onverify={handleTurnstileVerify} />
							<input type="hidden" name="cf-turnstile-response" value={turnstileToken || ""} />
						</div>
					{/if}

					<!-- Submit Button -->
					<button
						type="submit"
						disabled={submitting || !isValidLength || !hasEmail}
						class="w-full px-6 py-3 bg-primary text-primary-foreground rounded-lg font-sans font-medium hover:bg-primary disabled:bg-primary/50 dark:disabled:bg-primary/50 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-2"
					>
						{#if submitting}
							<svg class="animate-spin h-5 w-5" viewBox="0 0 24 24">
								<circle
									class="opacity-25"
									cx="12"
									cy="12"
									r="10"
									stroke="currentColor"
									stroke-width="4"
									fill="none"
								></circle>
								<path
									class="opacity-75"
									fill="currentColor"
									d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
								></path>
							</svg>
							Starting visit...
						{:else}
							Start the conversation
						{/if}
					</button>
				</form>
			</GlassCard>
		{/if}

		<!-- Back Link -->
		<p class="text-center text-sm text-foreground-subtle font-sans mt-6">
			<a href="/porch" class="text-primary hover:text-primary/80 underline">Back to the Porch</a>
		</p>
	</div>
</main>

<Footer />
