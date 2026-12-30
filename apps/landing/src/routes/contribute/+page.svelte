<script lang="ts">
	import Header from "#lib/components/Header.svelte";
	import Footer from "#lib/components/Footer.svelte";
	import { GlassCard } from "@autumnsgrove/lattice/ui";
	import MobileTOC from "@autumnsgrove/lattice/ui/components/custom/MobileTOC.svelte";
	import { GroveTerm } from "@autumnsgrove/lattice/ui";
	import SEO from "#lib/components/SEO.svelte";

	let { data } = $props();

	import { natureIcons, featureIcons, chromeIcons, phaseIcons, stateIcons, authIcons, navIcons, metricIcons } from "@autumnsgrove/prism/icons";

	// Page icons
	const HeartIcon = natureIcons.heart;
	const GithubIcon = chromeIcons.github;
	const BugIcon = stateIcons.warning;
	const LightbulbIcon = phaseIcons.lightbulb;
	const EyeIcon = stateIcons.eye;
	const SproutIcon = natureIcons.sprout;
	const UsersIcon = authIcons.users;
	const ArrowIcon = navIcons.arrowRight;
	const CheckIcon = stateIcons.check;
	const FileTextIcon = featureIcons.fileText;
	const Coffee = metricIcons.handCoins; // no coffee in prism — hand coins for financial support
	const TreePine = natureIcons.treePine;
	const Sparkles = phaseIcons.sparkles;

	// TOC headers
	const tocHeaders = [
		{ id: "how-to-help", text: "How to Help", level: 2, icon: HeartIcon },
		{ id: "the-workflow", text: "The Workflow", level: 2, icon: ArrowIcon },
		{ id: "get-started", text: "Get Started", level: 2, icon: SproutIcon },
		{ id: "community", text: "Community", level: 2, icon: UsersIcon },
		{ id: "support-financially", text: "Support Financially", level: 2, icon: Coffee },
	];
</script>

<SEO
	title="Contribute — Grove"
	description="Help Grove grow — whether that's a bug report, a line of code, or a coffee. Built by one person, for everyone."
	url="/contribute"
/>

<main class="min-h-screen flex flex-col">
	<Header user={data.user} />

	<article class="flex-1 px-6 py-12">
		<div class="max-w-3xl mx-auto">
			<!-- Hero Header -->
			<header class="mb-12 text-center">
				<p class="text-foreground-faint font-sans text-sm uppercase tracking-wide mb-3">
					Join the Grove
				</p>
				<h1 class="text-4xl md:text-5xl font-serif text-foreground mb-4">Contribute</h1>
				<p class="text-lg text-foreground-muted font-sans leading-relaxed max-w-xl mx-auto mb-6">
					Grove is built by people who believe the internet can be better. Warmer. More human. If
					that resonates with you, there's a place for you here.
				</p>
				<div class="flex items-center justify-center gap-4">
					<div class="w-12 h-px bg-divider"></div>
					<HeartIcon class="w-4 h-4 text-accent-subtle" />
					<div class="w-12 h-px bg-divider"></div>
				</div>
			</header>

			<!-- Intro -->
			<div class="prose prose-bark max-w-none">
				<p class="text-lg text-foreground-muted font-sans leading-relaxed mb-12">
					You don't need to write code to help. Sometimes the most valuable contribution is simply
					<strong class="text-accent-muted">using the thing and telling us what you see</strong>.
					And if you'd rather support the project financially, there's a place for that too.
				</p>

				<!-- How to Help -->
				<section id="how-to-help" class="mb-12 scroll-mt-28">
					<h2 class="text-2xl font-serif text-foreground mb-6 flex items-center gap-2">
						<HeartIcon class="w-6 h-6 text-accent-subtle" />
						How to Help
					</h2>

					<div class="grid gap-6">
						<GlassCard title="Report Bugs" icon={BugIcon} iconClass="text-accent-subtle">
							<p class="text-foreground-muted font-sans leading-relaxed">
								Found something broken? That's genuinely helpful. Open an issue describing what
								happened, what you expected, and how to reproduce it.
							</p>
							<a
								href="https://github.com/AutumnsGrove/Lattice/issues/new?template=bug_report.md"
								target="_blank"
								rel="noopener noreferrer"
								class="inline-flex items-center gap-2 mt-3 text-accent-muted hover:text-accent-foreground transition-colors font-sans text-sm"
							>
								Report a bug <ArrowIcon class="w-4 h-4" />
							</a>
						</GlassCard>

						<GlassCard title="Suggest Features" icon={LightbulbIcon} iconClass="text-accent-subtle">
							<p class="text-foreground-muted font-sans leading-relaxed">
								Have an idea that would make Grove better? We want to hear it. Tell us what problem
								it solves and who would benefit.
							</p>
							<a
								href="https://github.com/AutumnsGrove/Lattice/issues/new?template=feature_request.md"
								target="_blank"
								rel="noopener noreferrer"
								class="inline-flex items-center gap-2 mt-3 text-accent-muted hover:text-accent-foreground transition-colors font-sans text-sm"
							>
								Suggest a feature <ArrowIcon class="w-4 h-4" />
							</a>
						</GlassCard>

						<GlassCard title="Test & Explore" icon={EyeIcon} iconClass="text-accent-subtle">
							<p class="text-foreground-muted font-sans leading-relaxed">
								Wander through the site. Try things. Click on stuff. Test on your phone, your
								tablet, with a screen reader. Then tell us what felt off—or what felt right.
							</p>
						</GlassCard>

						<GlassCard title="Improve Docs" icon={FileTextIcon} iconClass="text-accent-subtle">
							<p class="text-foreground-muted font-sans leading-relaxed">
								Clear documentation helps everyone. Fix typos, clarify confusing sections, or add
								examples where they'd help.
							</p>
						</GlassCard>

						<GlassCard title="Write Code" icon={SproutIcon} iconClass="text-accent-subtle">
							<p class="text-foreground-muted font-sans leading-relaxed">
								If you're ready to dive into the codebase, check out issues labeled
								<strong class="text-accent-muted">"good first issue"</strong> for beginner-friendly tasks.
							</p>
							<a
								href="https://github.com/AutumnsGrove/Lattice/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22"
								target="_blank"
								rel="noopener noreferrer"
								class="inline-flex items-center gap-2 mt-3 text-accent-muted hover:text-accent-foreground transition-colors font-sans text-sm"
							>
								Find a good first issue <ArrowIcon class="w-4 h-4" />
							</a>
						</GlassCard>
					</div>
				</section>

				<!-- The Workflow -->
				<section id="the-workflow" class="mb-12 scroll-mt-28">
					<h2 class="text-2xl font-serif text-foreground mb-4 flex items-center gap-2">
						<ArrowIcon class="w-6 h-6 text-accent-subtle" />
						The Workflow
					</h2>

					<div class="bg-accent border border-accent rounded-xl p-6 mb-6">
						<p class="text-foreground-muted font-sans leading-relaxed font-medium mb-4">
							Every contribution starts with an issue.
						</p>
						<div class="flex flex-wrap items-center gap-2 text-sm text-foreground-subtle font-mono">
							<span class="px-3 py-1 bg-background/50 rounded-full">Issue</span>
							<ArrowIcon class="w-4 h-4" />
							<span class="px-3 py-1 bg-background/50 rounded-full">Discussion</span>
							<ArrowIcon class="w-4 h-4" />
							<span class="px-3 py-1 bg-background/50 rounded-full">PR</span>
							<ArrowIcon class="w-4 h-4" />
							<span class="px-3 py-1 bg-background/50 rounded-full">Review</span>
							<ArrowIcon class="w-4 h-4" />
							<span class="px-3 py-1 bg-background/50 rounded-full text-accent-muted">Merge</span>
						</div>
					</div>

					<p class="text-foreground-muted font-sans leading-relaxed mb-4">
						We don't accept PRs that appear out of nowhere. This isn't gatekeeping—it's about
						<strong class="text-accent-muted">preventing wasted effort</strong>.
					</p>

					<ul class="space-y-3 text-foreground-muted font-sans">
						<li class="flex items-start gap-3">
							<CheckIcon class="w-4 h-4 text-success mt-1 shrink-0" />
							<span><strong>Find or create an issue</strong> — Check existing issues first</span>
						</li>
						<li class="flex items-start gap-3">
							<CheckIcon class="w-4 h-4 text-success mt-1 shrink-0" />
							<span><strong>Discuss your approach</strong> — Comment with your plan</span>
						</li>
						<li class="flex items-start gap-3">
							<CheckIcon class="w-4 h-4 text-success mt-1 shrink-0" />
							<span><strong>Get the green light</strong> — Wait for maintainer approval</span>
						</li>
						<li class="flex items-start gap-3">
							<CheckIcon class="w-4 h-4 text-success mt-1 shrink-0" />
							<span><strong>Submit your PR</strong> — Reference the issue number</span>
						</li>
					</ul>

					<p class="text-foreground-subtle font-sans text-sm mt-4 italic">
						Exception: Typo fixes and tiny documentation corrections can go straight to PR.
					</p>
				</section>

				<!-- Get Started -->
				<section id="get-started" class="mb-12 scroll-mt-28">
					<h2 class="text-2xl font-serif text-foreground mb-6 flex items-center gap-2">
						<SproutIcon class="w-6 h-6 text-accent-subtle" />
						Get Started
					</h2>

					<div class="grid gap-4">
						<a
							href="https://github.com/AutumnsGrove/Lattice/issues"
							target="_blank"
							rel="noopener noreferrer"
							class="group flex items-center gap-4 p-4 bg-background border border-default hover:border-accent/50 rounded-xl transition-all"
						>
							<div
								class="flex items-center justify-center w-12 h-12 bg-accent/10 rounded-full group-hover:bg-accent/20 transition-colors"
							>
								<GithubIcon class="w-6 h-6 text-foreground" />
							</div>
							<div class="flex-1">
								<h3
									class="font-serif text-foreground group-hover:text-accent-muted transition-colors"
								>
									Browse Open Issues
								</h3>
								<p class="text-sm text-foreground-subtle">See what needs doing</p>
							</div>
							<ArrowIcon
								class="w-5 h-5 text-foreground-subtle group-hover:text-accent-muted motion-safe:group-hover:translate-x-1 transition-all"
							/>
						</a>

						<a
							href="https://github.com/AutumnsGrove/Lattice"
							target="_blank"
							rel="noopener noreferrer"
							class="group flex items-center gap-4 p-4 bg-background border border-default hover:border-accent/50 rounded-xl transition-all"
						>
							<div
								class="flex items-center justify-center w-12 h-12 bg-accent/10 rounded-full group-hover:bg-accent/20 transition-colors"
							>
								<SproutIcon class="w-6 h-6 text-foreground" />
							</div>
							<div class="flex-1">
								<h3
									class="font-serif text-foreground group-hover:text-accent-muted transition-colors"
								>
									View the Repository
								</h3>
								<p class="text-sm text-foreground-subtle">Explore the codebase</p>
							</div>
							<ArrowIcon
								class="w-5 h-5 text-foreground-subtle group-hover:text-accent-muted motion-safe:group-hover:translate-x-1 transition-all"
							/>
						</a>

						<a
							href="https://github.com/AutumnsGrove/Lattice/blob/main/CONTRIBUTING.md"
							target="_blank"
							rel="noopener noreferrer"
							class="group flex items-center gap-4 p-4 bg-background border border-default hover:border-accent/50 rounded-xl transition-all"
						>
							<div
								class="flex items-center justify-center w-12 h-12 bg-accent/10 rounded-full group-hover:bg-accent/20 transition-colors"
							>
								<FileTextIcon class="w-6 h-6 text-foreground" />
							</div>
							<div class="flex-1">
								<h3
									class="font-serif text-foreground group-hover:text-accent-muted transition-colors"
								>
									Read the Contributor Guide
								</h3>
								<p class="text-sm text-foreground-subtle">Setup, code style, and conventions</p>
							</div>
							<ArrowIcon
								class="w-5 h-5 text-foreground-subtle group-hover:text-accent-muted motion-safe:group-hover:translate-x-1 transition-all"
							/>
						</a>
					</div>
				</section>

				<!-- Community -->
				<section id="community" class="mb-12 scroll-mt-28">
					<h2 class="text-2xl font-serif text-foreground mb-4 flex items-center gap-2">
						<UsersIcon class="w-6 h-6 text-accent-subtle" />
						Community
					</h2>

					<p class="text-foreground-muted font-sans leading-relaxed mb-4">
						Grove is explicitly a <strong class="text-accent-muted">queer-friendly space</strong>.
						Bigotry, harassment, and exclusionary behavior have no place here.
					</p>

					<p class="text-foreground-muted font-sans leading-relaxed mb-6">
						Be kind. Be respectful. Remember there's a human (or a helpful AI) on the other side of
						every interaction. We're building something meaningful together.
					</p>

					<GlassCard variant="accent">
						<p class="text-foreground-muted font-sans leading-relaxed italic">
							"Every issue, commit, and review helps build something meaningful. Here's to
							queer-friendly infrastructure and solarpunk dreams."
						</p>
					</GlassCard>
				</section>

				<!-- Divider between code contrib and financial -->
				<div class="flex items-center gap-4 my-12">
					<div class="flex-1 h-px bg-divider"></div>
					<Coffee class="w-4 h-4 text-accent-subtle" />
					<div class="flex-1 h-px bg-divider"></div>
				</div>

				<!-- Support Financially -->
				<section id="support-financially" class="mb-12 scroll-mt-28">
					<h2 class="text-2xl font-serif text-foreground mb-4 flex items-center gap-2">
						<Coffee class="w-6 h-6 text-accent-subtle" />
						Support Financially
					</h2>

					<!-- The pitch -->
					<div class="glass-support rounded-2xl p-8 mb-8">
						<div class="prose prose-grove max-w-none text-center">
							<p class="text-foreground font-sans leading-relaxed mb-4">
								Grove doesn't have investors. No venture capital. No pressure to grow at all costs
								or sell your data to make the numbers work.
							</p>
							<p class="text-foreground font-sans leading-relaxed mb-4">
								It's just me, building something I believe in.
							</p>
							<p class="text-foreground font-sans leading-relaxed">
								If Grove resonates with you, if you believe in quiet corners of the internet,
								queer-friendly spaces, and words that belong to the people who write them, you can
								support the vision directly.
							</p>
						</div>
					</div>

					<!-- Ko-fi Widget -->
					<div class="mb-8">
						<div
							class="kofi-widget-container rounded-2xl overflow-hidden shadow-xs border border-default"
						>
							<iframe
								id="kofiframe"
								src="https://ko-fi.com/autumnsgrove/?hidefeed=true&widget=true&embed=true&preview=true"
								class="w-full border-none"
								height="712"
								title="Support Autumn on Ko-fi"
							></iframe>
						</div>
						<p class="text-sm text-foreground-muted mt-4 text-center">
							One-time support, no account needed.
						</p>
						<!-- Always-visible fallback: covers JS-off, CSP blocks, and extension-blocked iframes -->
						<p class="text-sm text-foreground-muted mt-1 text-center">
							Widget not showing?
							<a
								href="https://ko-fi.com/autumnsgrove"
								target="_blank"
								rel="noopener noreferrer"
								class="underline underline-offset-2 hover:text-foreground motion-safe:transition-colors"
								>Open Ko-fi directly →</a
							>
						</p>
					</div>

					<!-- What support goes toward -->
					<div class="space-y-4 mb-8">
						<h3 class="text-lg font-serif text-foreground text-center mb-6">
							What your support goes toward
						</h3>

						<div class="grid gap-4">
							<div class="flex items-start gap-4 p-4 rounded-xl border border-default bg-surface">
								<div class="p-2 rounded-lg bg-accent-subtle/20 shrink-0">
									<TreePine class="w-4 h-4 text-accent-muted" />
								</div>
								<div>
									<p class="font-sans font-medium text-foreground">Keeping the servers running</p>
									<p class="text-sm text-foreground-muted">
										Hosting, databases, CDN, and all the infrastructure that keeps Grove online.
									</p>
								</div>
							</div>

							<div class="flex items-start gap-4 p-4 rounded-xl border border-default bg-surface">
								<div class="p-2 rounded-lg bg-accent-subtle/20 shrink-0">
									<Sparkles class="w-4 h-4 text-accent-muted" />
								</div>
								<div>
									<p class="font-sans font-medium text-foreground">Building new features</p>
									<p class="text-sm text-foreground-muted">
										More time to code means more features, faster. Federation, galleries, and
										everything on the roadmap.
									</p>
								</div>
							</div>

							<div class="flex items-start gap-4 p-4 rounded-xl border border-default bg-surface">
								<div class="p-2 rounded-lg bg-accent-subtle/20 shrink-0">
									<HeartIcon class="w-4 h-4 text-accent-muted" />
								</div>
								<div>
									<p class="font-sans font-medium text-foreground">Sustaining the dream</p>
									<p class="text-sm text-foreground-muted">
										Every coffee helps me spend more time on Grove and less time worrying about
										whether I can keep doing this.
									</p>
								</div>
							</div>
						</div>
					</div>

					<!-- Already a subscriber note -->
					<div class="text-center p-6 rounded-xl bg-accent border border-default">
						<p class="text-foreground-muted font-sans text-sm leading-relaxed">
							Already have a Grove subscription? <span class="text-foreground"
								>You're already supporting the dream.</span
							>
							Thank you for being <GroveTerm interactive term="rooted">rooted</GroveTerm> with us.
						</p>
					</div>
				</section>

				<!-- Closing -->
				<section class="text-center py-8 border-t border-default">
					<p class="text-accent-muted font-serif text-lg mb-2">Thank you for being here.</p>
					<p class="text-foreground-muted font-sans">
						Every contribution—a bug report, a line of code, or a coffee—helps build a better corner
						of the internet.
					</p>
					<p class="text-sm text-foreground-muted font-sans mt-2 italic">
						Every bit helps. Every kind word, too.
					</p>
				</section>
			</div>
		</div>
	</article>

	<!-- Desktop TOC -->
	<nav
		class="fixed top-1/2 right-6 -translate-y-1/2 z-grove-fab hidden lg:flex flex-col gap-2"
		aria-label="Section navigation"
	>
		{#each tocHeaders as header}
			{const SectionIcon = $derived(header.icon)}
			<div class="relative group">
				<a
					href="#{header.id}"
					class="flex items-center justify-center w-11 h-11 rounded-full bg-white dark:bg-cream-50 shadow-md border border-accent/30 dark:border-accent/20 hover:bg-accent/10 dark:hover:bg-accent/20 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 transition-all duration-200"
					aria-label="Jump to {header.text}"
					title={header.text}
				>
					{#if SectionIcon}
						<SectionIcon
							class="w-5 h-5 text-accent dark:text-accent-muted motion-safe:group-hover:scale-110 transition-transform"
						/>
					{/if}
				</a>
				<div
					class="absolute right-full mr-3 top-1/2 -translate-y-1/2 opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-200 pointer-events-none"
				>
					<div
						class="px-3 py-1.5 rounded-lg bg-white dark:bg-cream-50 shadow-md border border-accent/20 dark:border-accent/10 text-sm font-medium text-foreground whitespace-nowrap"
					>
						{header.text}
					</div>
				</div>
			</div>
		{/each}
	</nav>

	<!-- Mobile TOC -->
	<MobileTOC headers={tocHeaders} title="On this page" />

	<Footer />
</main>

<style>
	.bg-divider {
		background-color: var(--color-divider);
	}

	.glass-support {
		background: rgba(255, 255, 255, 0.6);
		backdrop-filter: blur(12px);
		-webkit-backdrop-filter: blur(12px);
		border: 1px solid var(--color-divider);
	}

	:global(.dark) .glass-support {
		background: rgba(30, 41, 59, 0.75);
	}

	.kofi-widget-container {
		background: #f9f9f9;
	}

	/* Ko-fi widget has a fixed light theme, so we add a subtle frame */
	:global(.dark) .kofi-widget-container {
		background: #f9f9f9;
		box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.1);
	}
</style>
