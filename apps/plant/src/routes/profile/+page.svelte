<script lang="ts">
	import {
		stateIcons,
		actionIcons,
		featureIcons,
		phaseIcons,
		blazeIcons,
	} from "@autumnsgrove/prism/icons";
	import { GlassCard } from "@autumnsgrove/lattice/ui";
	import { COLOR_PRESETS, DEFAULT_ACCENT_COLOR } from "@autumnsgrove/lattice/platform/config";
	import { suggestReadableColor } from "@autumnsgrove/prism";
	import { submitFormAndGo } from "#lib/submit-form.js";

	let { data } = $props();

	// Form state - initialize from props on first render only
	// svelte-ignore state_referenced_locally
	let displayName = $state(data.user?.displayName || "");
	let username = $state("");
	let favoriteColor = $state<string | null>(null);

	// Favorite Color legend chip previews the chosen accent live, falling back
	// to the picker's own default swatch (not a themed UI accent) until one is chosen.
	// accent-ok
	const legendChipColor = $derived(favoriteColor ?? DEFAULT_ACCENT_COLOR);
	const legendChipTextColor = $derived(suggestReadableColor(legendChipColor));
	let selectedInterests = $state<string[]>([]);

	// Submission state
	let isSubmitting = $state(false);
	let submitError = $state<string | null>(null);

	// Username validation state
	let usernameStatus = $state<"idle" | "checking" | "available" | "taken" | "error">("idle");
	let usernameError = $state<string | null>(null);
	let usernameSuggestions = $state<string[]>([]);
	let debounceTimer: ReturnType<typeof setTimeout>;

	// Available interests
	const interests = [
		{ id: "writing", label: "Writing / Blogging", icon: actionIcons.penTool },
		{ id: "photography", label: "Photography", icon: blazeIcons.camera },
		{ id: "art", label: "Art / Design", icon: featureIcons.palette },
		{ id: "cooking", label: "Cooking / Food", icon: blazeIcons.chefHat },
		{ id: "tech", label: "Technology", icon: blazeIcons.laptop },
		{ id: "travel", label: "Travel", icon: blazeIcons.plane },
		{ id: "personal", label: "Personal / Journal", icon: featureIcons.bookOpen },
		{ id: "business", label: "Business / Professional", icon: blazeIcons.briefcase },
		{ id: "other", label: "Other", icon: phaseIcons.star },
	];

	// Color presets imported from shared config (ensures consistency with Arbor settings)

	// Check username availability
	async function checkUsername(value: string) {
		const trimmed = value.toLowerCase().trim();

		if (!trimmed || trimmed.length < 3) {
			usernameStatus = "idle";
			usernameError = trimmed.length > 0 ? "At least 3 characters" : null;
			usernameSuggestions = [];
			return;
		}

		usernameStatus = "checking";
		usernameError = null;
		usernameSuggestions = [];

		try {
			const res = await fetch(`/api/check-username?username=${encodeURIComponent(trimmed)}`); // csrf-ok: GET-only read
			const result = (await res.json()) as {
				available?: boolean;
				error?: string;
				suggestions?: string[];
			};

			if (result.available) {
				usernameStatus = "available";
				usernameError = null;
			} else {
				usernameStatus = "taken";
				usernameError = result.error || "Username not available";
				usernameSuggestions = result.suggestions || [];
			}
		} catch {
			usernameStatus = "error";
			usernameError = "Unable to check availability";
		}
	}

	// Debounced username check
	function onUsernameInput() {
		clearTimeout(debounceTimer);
		debounceTimer = setTimeout(() => checkUsername(username), 300);
	}

	// Select a suggested username
	function selectSuggestion(suggestion: string) {
		username = suggestion;
		checkUsername(suggestion);
	}

	// Toggle interest selection
	function toggleInterest(id: string) {
		if (selectedInterests.includes(id)) {
			selectedInterests = selectedInterests.filter((i) => i !== id);
		} else {
			selectedInterests = [...selectedInterests, id];
		}
	}

	// Submit profile via JSON API (grove-router POST proxy fix)
	async function saveProfile() {
		if (!displayName || usernameStatus !== "available" || isSubmitting) return;

		isSubmitting = true;
		submitError = null;

		const error = await submitFormAndGo("/api/save-profile", {
			displayName,
			username,
			favoriteColor,
			interests: selectedInterests,
		});

		if (error) submitError = error;
		isSubmitting = false;
	}
</script>

<div class="animate-fade-in">
	<!-- Back navigation -->
	<div class="flex items-center gap-2 mb-6">
		<a
			href="/auth/logout"
			class="inline-flex items-center gap-1.5 text-sm text-foreground-muted hover:text-foreground transition-colors"
		>
			<stateIcons.x class="w-4 h-4" />
			Start over with different account
		</a>
	</div>

	<!-- Header -->
	<div class="text-center mb-8">
		<h1 class="text-2xl md:text-3xl font-medium text-foreground mb-2">Tell us about yourself</h1>
		<p class="text-foreground-muted">
			Let's get you settled in. Pick a name and claim your corner of the Grove.
		</p>
	</div>

	<!-- Form -->
	<GlassCard variant="frosted" class="max-w-md mx-auto">
		<div class="space-y-6">
			<!-- Display Name -->
			<div>
				<label for="displayName" class="block text-sm font-medium text-foreground mb-1.5">
					Display Name <span class="text-error">*</span>
				</label>
				<input
					type="text"
					id="displayName"
					name="displayName"
					bind:value={displayName}
					placeholder="How should we call you?"
					required
					class="w-full px-4 py-3 rounded-lg bg-white/70 dark:bg-bark-800/50 backdrop-blur-xs border border-border/50 text-foreground placeholder:text-foreground-faint transition-all focus:outline-hidden focus:border-primary focus:bg-white/80 dark:focus:bg-bark-800/70 focus:ring-2 focus:ring-primary/20"
				/>
				<p class="text-xs text-foreground-subtle mt-1">
					This is how your name appears on your blog.
				</p>
			</div>

			<!-- Username / Subdomain -->
			<div>
				<label for="username" class="block text-sm font-medium text-foreground mb-1.5">
					Username <span class="text-error">*</span>
				</label>
				<div class="relative">
					<input
						type="text"
						id="username"
						name="username"
						bind:value={username}
						oninput={onUsernameInput}
						placeholder="yourname"
						required
						class="w-full px-4 py-3 pr-32 rounded-lg bg-white/70 dark:bg-bark-800/50 backdrop-blur-xs border text-foreground placeholder:text-foreground-faint transition-all focus:outline-hidden focus:bg-white/80 dark:focus:bg-bark-800/70 focus:ring-2 focus:ring-primary/20 {usernameStatus ===
						'available'
							? 'border-success focus:border-success'
							: usernameStatus === 'taken' || usernameStatus === 'error'
								? 'border-error focus:border-error'
								: 'border-border/50 focus:border-primary'}"
					/>
					<div class="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-2">
						<span class="text-sm text-foreground-subtle">.grove.place</span>
						{#if usernameStatus === "checking"}
							<stateIcons.loader class="w-4 h-4 animate-spin text-foreground-subtle" />
						{:else if usernameStatus === "available"}
							<stateIcons.check class="w-4 h-4 text-success" />
						{:else if usernameStatus === "taken" || usernameStatus === "error"}
							<stateIcons.x class="w-4 h-4 text-error" />
						{/if}
					</div>
				</div>

				{#if usernameError}
					<p class="text-xs text-error mt-1">{usernameError}</p>
				{:else if usernameStatus === "available"}
					<p class="text-xs text-success mt-1">
						{username}.grove.place is available!
					</p>
				{:else}
					<p class="text-xs text-foreground-subtle mt-1">
						This becomes your blog URL: <strong>yourname.grove.place</strong>
					</p>
				{/if}
				<p class="text-xs text-foreground-faint mt-0.5">You can change this later in Arbor.</p>

				<!-- Username suggestions -->
				{#if usernameSuggestions.length > 0}
					<div class="mt-2">
						<p class="text-xs text-foreground-subtle mb-1">Try one of these:</p>
						<div class="flex flex-wrap gap-2">
							{#each usernameSuggestions as suggestion}
								<button
									type="button"
									onclick={() => selectSuggestion(suggestion)}
									class="text-xs px-3 py-1.5 rounded-md bg-white/60 dark:bg-bark-800/40 backdrop-blur-xs border border-border/50 text-foreground hover:bg-white/70 dark:hover:bg-bark-800/60 hover:border-primary transition-all"
								>
									{suggestion}
								</button>
							{/each}
						</div>
					</div>
				{/if}
			</div>

			<!-- Favorite Color (Optional) -->
			<fieldset
				class="relative p-4 pt-5 rounded-lg bg-white/50 dark:bg-bark-800/30 backdrop-blur-xs border border-border/40"
			>
				<!-- Native <legend> straddles the fieldset border with no background of its own,
				     making it unreadable — position it as a solid chip instead, matching the
				     plan-status badges on the plans page (absolute -top-3, solid bg, rounded-full). -->
				<legend
					class="absolute -top-3 left-4 z-10 inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium shadow-lg transition-colors duration-300"
					style="background-color: {legendChipColor}; color: {legendChipTextColor};"
				>
					Favorite Color <span class="opacity-80">(optional)</span>
				</legend>
				<p class="text-xs text-foreground-subtle mb-3">
					This will be your blog's accent color. You can change it later.
				</p>

				<div class="grid grid-cols-4 gap-2.5">
					{#each COLOR_PRESETS as color}
						<button
							type="button"
							onclick={() => (favoriteColor = favoriteColor === color.hex ? null : color.hex)}
							class="aspect-square rounded-lg border-3 transition-all hover:scale-105 relative {favoriteColor ===
							color.hex
								? 'border-foreground shadow-lg ring-2 ring-foreground/20'
								: 'border-border/40'}"
							style="background-color: {color.hex}"
							title={color.name}
						>
							{#if favoriteColor === color.hex}
								<div class="absolute inset-0 flex items-center justify-center">
									<stateIcons.check class="w-6 h-6 text-white drop-shadow-lg" />
								</div>
							{/if}
						</button>
					{/each}
				</div>
				<input type="hidden" name="favoriteColor" value={favoriteColor || ""} />
			</fieldset>

			<!-- Interests (Optional) -->
			<fieldset>
				<legend class="block text-sm font-medium text-foreground mb-1.5">
					What brings you to Grove? <span class="text-foreground-subtle">(optional)</span>
				</legend>
				<p class="text-xs text-foreground-subtle mb-3">
					Select all that apply. This helps us personalize your experience.
				</p>

				<div class="grid grid-cols-2 gap-3">
					{#each interests as interest}
						{const Icon = $derived(interest.icon)}
						<button
							type="button"
							onclick={() => toggleInterest(interest.id)}
							class="flex items-center gap-3 p-4 rounded-lg backdrop-blur-xs border text-left text-sm transition-all relative {selectedInterests.includes(
								interest.id,
							)
								? 'bg-white/70 dark:bg-bark-800/60 border-primary border-2 shadow-md'
								: 'bg-white/50 dark:bg-bark-800/30 border-border/50 hover:bg-white/60 dark:hover:bg-bark-800/45'}"
						>
							<Icon
								class="w-5 h-5 {selectedInterests.includes(interest.id)
									? 'text-primary'
									: 'text-foreground-muted'}"
							/>
							<span class="text-foreground font-medium">{interest.label}</span>
							{#if selectedInterests.includes(interest.id)}
								<stateIcons.check class="w-4 h-4 text-primary ml-auto" />
							{/if}
						</button>
					{/each}
				</div>
				<input type="hidden" name="interests" value={JSON.stringify(selectedInterests)} />
			</fieldset>

			<!-- Error -->
			{#if submitError}
				<div
					class="p-3 rounded-lg bg-error-bg/80 dark:bg-error-bg/30 border border-error dark:border-error text-error dark:text-error text-sm"
				>
					{submitError}
				</div>
			{/if}

			<!-- Submit -->
			<button
				type="button"
				onclick={saveProfile}
				disabled={!displayName || usernameStatus !== "available" || isSubmitting}
				class="btn-primary w-full"
			>
				{#if isSubmitting}
					<stateIcons.loader class="w-[18px] h-[18px] animate-spin" />
					Saving...
				{:else}
					Continue to Plans
				{/if}
			</button>
		</div>
	</GlassCard>
</div>
