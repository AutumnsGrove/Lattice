<script lang="ts">
	/**
	 * Fireside — the fire lives inside the editor, not over it, and it writes.
	 *
	 * Structure comes from `docs/specs/fireside-spec.md`; the API is the routes
	 * under `/api/fireside`. Two modes, one surface:
	 *
	 *   solo  — no words yet: the conversation IS the editor surface.
	 *   above — there is substance: the fire sits above your words instead of
	 *           replacing them, so a draft you care about is never hidden.
	 *
	 * The turn is a real loop with hands: Wisp reads the page, edits blocks, adds
	 * margin notes, and answers in one streamed response. The panel applies the
	 * page the tools left to the editor through `onedit` (the page owns the editor's
	 * content, so the panel never races autosave), and keeps one Undo for the turn.
	 */
	import { actionIcons, navIcons, stateIcons, toolIcons } from "@autumnsgrove/prism/icons";

	/** A margin note, anchored to the editor's own paragraph numbering. */
	export interface FiresideVine {
		anchor: string;
		text: string;
	}

	/** What the panel hands the page when a turn changed the draft, title or vines. */
	export interface FiresideEdit {
		draft: string;
		title?: string;
		vines: FiresideVine[];
		sessionId: string;
		/** True when a writer pressed Undo for this turn. */
		revert?: boolean;
	}

	interface Props {
		open?: boolean;
		mode?: "solo" | "above";
		/** What is already in the editor. Sent with each turn so the tools can read it. */
		draftPreview?: string;
		/** The title as it stands, so `set_title` can change it and Undo can restore it. */
		titlePreview?: string;
		/** False when the Wanderer has no OpenRouter key yet. The door still opens. */
		hasKey?: boolean;
		onclose?: () => void;
		/** The page applies the edit (or reverts it) to the editor, title and gutter. */
		onedit?: (change: FiresideEdit) => void;
	}

	let {
		open = $bindable(false),
		mode = "solo",
		draftPreview = "",
		titlePreview = "",
		hasKey = true,
		onclose,
		onedit,
	}: Props = $props();

	const Flame = toolIcons.fireside;
	const Send = actionIcons.send;
	const ChevronUp = navIcons.chevronUp;
	const ChevronDown = navIcons.chevronDown;

	const AI_SETTINGS_HREF = "/arbor/settings/ai";

	/** What each tool is doing, said in the writer's language rather than the tool's. */
	const TOOL_VERBS: Record<string, string> = {
		read_draft: "Reading the draft",
		read_page: "Reading your pages",
		read_curio: "Reading your curios",
		read_my_recent_posts: "Reading your past posts",
		append_blocks: "Adding to the draft",
		insert_blocks: "Inserting into the draft",
		replace_block: "Rewriting a block",
		delete_block: "Removing a block",
		add_vine: "Adding a margin note",
		set_title: "Naming the post",
	};

	/** The same steps, in the past tense, for the quiet receipt under the reply. */
	const TOOL_PAST: Record<string, string> = {
		read_draft: "read the draft",
		read_page: "read your pages",
		read_curio: "read your curios",
		read_my_recent_posts: "read your past posts",
		append_blocks: "added to the draft",
		insert_blocks: "inserted into the draft",
		replace_block: "rewrote a block",
		delete_block: "removed a block",
		add_vine: "added a margin note",
		set_title: "named the post",
	};

	function friendlyTool(name: string): string {
		return TOOL_VERBS[name] ?? "Working on the draft";
	}

	function friendlyPast(name: string): string {
		return TOOL_PAST[name] ?? "worked on the draft";
	}

	/**
	 * The house rule is that client code does not call `fetch` bare. Importing the
	 * engine's `api` helper here made the component suite hang, so this carries the
	 * two things that rule exists for — the CSRF token the layout renders, and
	 * `credentials: "include"` — and each call is marked `csrf-ok` accordingly.
	 */
	function csrfToken(): string | null {
		if (typeof document === "undefined") return null;
		return (
			document.cookie
				.split("; ")
				.find((row) => row.startsWith("csrf_token="))
				?.split("=")[1] ??
			document.querySelector('meta[name="csrf-token"]')?.getAttribute("content") ??
			null
		);
	}

	const NOT_FOUND = /\b404\b|not found/i;
	const NO_KEY = /no ai key is set|settings → ai/i;

	interface Message {
		id: string;
		role: "user" | "wisp";
		kind: "turn" | "draft";
		content: string;
	}

	interface LiveStep {
		name: string;
		phase: "start" | "end";
		ok?: boolean;
		summary?: string;
	}

	interface ActivityEntry {
		name: string;
		ok?: boolean;
		summary?: string;
	}

	interface DoneEvent {
		type: "done";
		reply: string;
		draft?: string;
		title?: string;
		vines?: FiresideVine[];
		edited?: boolean;
		activity?: ActivityEntry[];
	}

	interface WireEvent {
		type?: string;
		phase?: string;
		name?: string;
		ok?: boolean;
		summary?: string;
		message?: string;
		reply?: string;
		draft?: string;
		title?: string;
		vines?: FiresideVine[];
		edited?: boolean;
		activity?: ActivityEntry[];
	}

	interface Receipt {
		steps: LiveStep[];
		/** Present only when the turn changed something; Undo restores it. */
		undo?: {
			beforeDraft: string;
			beforeTitle: string;
			addedVines: FiresideVine[];
			undone?: boolean;
		};
		open?: boolean;
	}

	let sessionId = $state<string | null>(null);
	let messages = $state<Message[]>([]);
	let receipts = $state<Record<string, Receipt>>({});
	let activity = $state<LiveStep[]>([]);
	let input = $state("");
	let thinking = $state(false);
	let starting = $state(false);
	let error = $state<string | null>(null);
	let unavailable = $state(false);
	let bodyOpen = $state(true);

	let logEl = $state<HTMLDivElement | null>(null);
	let rootEl = $state<HTMLDivElement | null>(null);
	let inputEl = $state<HTMLTextAreaElement | null>(null);
	let everScrolled = false;

	/** Long messages used to sit in a one-row box. Cap at a readable slice of the window. */
	const INPUT_MAX_HEIGHT = 280;

	function growInput() {
		if (!inputEl || typeof window === "undefined") return;
		inputEl.style.height = "auto";
		const ceiling = Math.min(INPUT_MAX_HEIGHT, Math.round(window.innerHeight * 0.4));
		const height = inputEl.scrollHeight;
		if (height === 0) return;
		inputEl.style.height = `${Math.min(height, ceiling)}px`;
	}

	// Grow with what the writer pastes or types; shrink back after a send clears it.
	$effect(() => {
		void input;
		void inputEl;
		growInput();
	});

	const hasWords = $derived(draftPreview.trim().length > 0);
	const placeholder = $derived(
		hasWords ? "What should I add or change?" : "Tell me what you want to say…",
	);

	/** The fire is taller than the space left under the page header; the page scrolls. */
	$effect(() => {
		if (!open || !rootEl) return;
		queueMicrotask(() => rootEl?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }));
	});

	// Keep the newest turn in view: on send, on a reply, on an activity update, on undo.
	$effect(() => {
		void messages.length;
		void thinking;
		void activity.length;
		void bodyOpen;
		void receipts;
		if (!open || !logEl) return;
		if (!everScrolled) {
			everScrolled = true;
			return;
		}
		queueMicrotask(() => logEl?.scrollTo?.({ top: logEl.scrollHeight, behavior: "smooth" }));
	});

	// Lighting the fire happens once per session, and only when the panel opens with
	// a key. A resume after that is a GET, so a refresh does not fork the conversation.
	$effect(() => {
		if (!open || !hasKey || sessionId !== null || starting) return;
		void begin();
	});

	async function begin() {
		starting = true;
		error = null;
		try {
			const started = await post<{ sessionId: string; opening: string }>("/api/fireside", {
				draft: draftPreview,
			});
			sessionId = started.sessionId;
			messages = [wispMessage(started.opening)];
		} catch (cause) {
			settle(cause);
		} finally {
			starting = false;
		}

		// The composer unlocks as soon as there is a session to send to; the resume
		// arrives after, and must not hold the writer's keyboard hostage while it does.
		if (sessionId !== null) void refresh(sessionId);
	}

	async function send() {
		const text = input.trim();
		if (text === "" || thinking || sessionId === null) return;

		// What the page held when the turn started — Undo's memory, and the base the
		// stale-page check compares against when the reply lands.
		const baseDraft = draftPreview;
		const baseTitle = titlePreview;
		const activeSession = sessionId;

		input = "";
		error = null;
		activity = [];
		messages = [
			...messages,
			{ id: `local-${Date.now()}`, role: "user", kind: "turn", content: text },
		];
		thinking = true;

		try {
			const done = await streamTurn(
				activeSession,
				{ message: text, draft: baseDraft, title: baseTitle },
				(step) => {
					if (step.phase === "start") {
						activity = [...activity, step];
						return;
					}
					let matched = false;
					activity = activity.map((item) => {
						if (!matched && item.phase === "start" && item.name === step.name) {
							matched = true;
							return { ...item, phase: "end" as const, ok: step.ok, summary: step.summary };
						}
						return item;
					});
					if (!matched) activity = [...activity, step];
				},
			);

			const steps: LiveStep[] =
				activity.length > 0
					? activity
					: (done.activity ?? []).map((entry) => ({
							name: entry.name,
							phase: "end" as const,
							ok: entry.ok,
							summary: entry.summary,
						}));

			const changed = done.edited === true;
			// The writer may have kept typing while Wisp worked. Applying the server's
			// older draft would clobber those words, so it is skipped and said plainly.
			const stale = draftPreview !== baseDraft || titlePreview !== baseTitle;

			if (changed && !stale) {
				onedit?.({
					draft: done.draft ?? baseDraft,
					title: done.title ?? baseTitle,
					vines: done.vines ?? [],
					sessionId: activeSession,
					revert: false,
				});
			}
			if (changed && stale) {
				error =
					"Your page changed while Wisp was writing, so those edits were not applied. Say it again and it'll fold them in.";
			}

			const reply = wispMessage(done.reply);
			messages = [...messages, reply];

			const undo =
				changed && !stale
					? { beforeDraft: baseDraft, beforeTitle: baseTitle, addedVines: done.vines ?? [] }
					: undefined;
			if (steps.length > 0 || undo) {
				receipts = {
					...receipts,
					[reply.id]: { steps, undo, open: false },
				};
			}
		} catch (cause) {
			// The writer's sentence stays in the transcript: they did say it.
			settle(cause);
		} finally {
			thinking = false;
			activity = [];
		}
	}

	/**
	 * The wire format is NDJSON: `tool` start/end events from Lyra's loop, then one
	 * `done` event. A response that is plain JSON still works — older deployments and
	 * a buffering proxy both look like that — so the turn never depends on streaming
	 * to succeed.
	 */
	async function streamTurn(
		forSession: string,
		payload: { message: string; draft: string; title: string },
		onStep: (step: LiveStep) => void,
	): Promise<DoneEvent> {
		const token = csrfToken();
		const response = await fetch(`/api/fireside/${forSession}/turn`, {
			// csrf-ok
			method: "POST",
			credentials: "include",
			headers: {
				"content-type": "application/json",
				...(token ? { "x-csrf-token": token } : {}),
			},
			body: JSON.stringify(payload),
		});

		if (!response.ok) {
			const body = (await response.json().catch(() => ({}))) as {
				message?: string;
				error?: string;
			};
			throw new Error(body.message ?? body.error ?? `${response.status} ${response.statusText}`);
		}

		const contentType = response.headers.get("content-type") ?? "";
		if (!contentType.includes("ndjson") || !response.body) {
			const body = parseWireEvent((await response.text()).trim());
			if (body?.type === "done") {
				return {
					type: "done",
					reply: typeof body.reply === "string" ? body.reply : "",
					draft: body.draft,
					title: body.title,
					vines: body.vines,
					edited: body.edited,
					activity: body.activity,
				};
			}
			throw new Error(
				body?.message ?? "Wisp could not answer that one. Your message is saved — try again.",
			);
		}

		const reader = response.body.getReader();
		const decoder = new TextDecoder();
		let buffer = "";
		let done: DoneEvent | null = null;

		for (;;) {
			const { value, done: ended } = await reader.read();
			if (ended) break;
			buffer += decoder.decode(value, { stream: true });
			const lines = buffer.split("\n");
			buffer = lines.pop() ?? "";
			for (const line of lines) {
				const event = parseWireEvent(line.trim());
				if (!event) continue;
				if (event.type === "tool") {
					onStep({
						name: event.name ?? "tool",
						phase: event.phase === "start" ? "start" : "end",
						ok: event.ok,
						summary: event.summary,
					});
				} else if (event.type === "done") {
					done = {
						type: "done",
						reply: typeof event.reply === "string" ? event.reply : "",
						draft: event.draft,
						title: event.title,
						vines: event.vines,
						edited: event.edited,
						activity: event.activity,
					};
				} else if (event.type === "error") {
					throw new Error(
						event.message ?? "Wisp could not answer that one. Your message is saved — try again.",
					);
				}
			}
		}

		if (!done) {
			throw new Error("Wisp could not answer that one. Your message is saved — try again.");
		}
		return done;
	}

	function parseWireEvent(line: string): WireEvent | null {
		if (line === "") return null;
		try {
			const parsed = JSON.parse(line) as unknown;
			return typeof parsed === "object" && parsed !== null ? (parsed as WireEvent) : null;
		} catch {
			return null;
		}
	}

	/** Put the page back the way it was before this turn, and take this turn's notes with it. */
	function undo(messageId: string) {
		const receipt = receipts[messageId];
		if (!receipt?.undo || receipt.undo.undone || sessionId === null) return;

		onedit?.({
			draft: receipt.undo.beforeDraft,
			title: receipt.undo.beforeTitle,
			vines: receipt.undo.addedVines,
			sessionId,
			revert: true,
		});
		receipts = {
			...receipts,
			[messageId]: { ...receipt, undo: { ...receipt.undo, undone: true } },
		};
	}

	function toggleReceipt(messageId: string) {
		const receipt = receipts[messageId];
		if (!receipt) return;
		receipts = { ...receipts, [messageId]: { ...receipt, open: !receipt.open } };
	}

	function receiptSummary(steps: LiveStep[]): string {
		const labels = steps.filter((step) => step.ok !== false).map((step) => friendlyPast(step.name));
		return labels.length === 0 ? "Nothing changed" : labels.join(" · ");
	}

	/** The conversation as the database has it, so a refresh resumes where it left off. */
	async function refresh(forSession = sessionId) {
		if (forSession === null) return;
		const before = messages.length;
		const body = await read<{
			messages: { id: string; role: "user" | "wisp"; kind: "turn" | "draft"; content: string }[];
		}>(`/api/fireside/${forSession}`);
		if (!body) return;
		// A read that started before the writer said something must not land after it:
		// adopting a stale transcript would erase a turn the server has already taken.
		if (messages.length !== before) return;
		if (body.messages.length === 0) return; // nothing to adopt; keep what is on screen
		messages = body.messages.map((message) => ({
			id: message.id,
			role: message.role,
			kind: message.kind === "draft" ? "draft" : "turn",
			content: displayContent(message),
		}));
	}

	/** Older sessions stored proposals as JSON; show a line a person can read. */
	function displayContent(message: { kind: string; content: string }): string {
		if (message.kind !== "draft") return message.content;
		try {
			const parsed = JSON.parse(message.content) as { title?: unknown };
			if (typeof parsed.title === "string") return `Wisp proposed a draft: “${parsed.title}”.`;
		} catch {
			// An older shape is still a proposal; the line just says less.
		}
		return "Wisp proposed a draft.";
	}

	function wispMessage(content: string): Message {
		return { id: `wisp-${crypto.randomUUID()}`, role: "wisp", kind: "turn", content };
	}

	/**
	 * Every failure the panel can meet, said in the writer's terms.
	 *
	 * `404` is not an error here: Fireside ships on beta, so a `404` means this
	 * deployment does not have it, and saying "not found" would read as a bug.
	 */
	function settle(cause: unknown) {
		const message = cause instanceof Error ? cause.message : "";
		if (NOT_FOUND.test(message)) {
			unavailable = true;
			return;
		}
		if (NO_KEY.test(message)) {
			hasKey = false;
			return;
		}
		error = message.trim() === "" ? "Something went wrong. Try again in a moment." : message;
	}

	async function post<T>(url: string, payload: unknown): Promise<T> {
		const response = await fetch(url, {
			method: "POST",
			credentials: "include",
			headers: {
				"content-type": "application/json",
				...(csrfToken() ? { "x-csrf-token": csrfToken() as string } : {}),
			},
			body: JSON.stringify(payload),
		}); // csrf-ok
		if (!response.ok) {
			const body = (await response.json().catch(() => ({}))) as {
				message?: string;
				error?: string;
			};
			throw new Error(body.message ?? body.error ?? `${response.status} ${response.statusText}`);
		}
		return (await response.json()) as T;
	}

	/** A read that is allowed to fail quietly: a resume is a nicety, not the turn. */
	async function read<T>(url: string): Promise<T | null> {
		try {
			const response = await fetch(url, { credentials: "include" }); // csrf-ok
			if (!response.ok) return null;
			return (await response.json()) as T;
		} catch {
			return null;
		}
	}

	/** Enter sends, Shift+Enter is a newline. Escape is the page's job (window). */
	function onKeydown(event: KeyboardEvent) {
		if (event.key === "Enter" && !event.shiftKey) {
			event.preventDefault();
			void send();
		}
	}

	function nudgeHeight(step: number) {
		if (mode !== "above" || !rootEl) return;
		const current = rootEl.getBoundingClientRect().height;
		heightPx = clampHeight(current + step);
	}

	// Above the words, the fire's height is the writer's call: start roomy and let
	// the grab handle pull it between a floor and 85% of the viewport.
	let heightPx = $state<number | null>(null);
	let dragging = $state(false);
	let dragFrom = { y: 0, h: 0 };

	const MIN_H = 150;
	const MAX_FRACTION = 0.85;

	function clampHeight(next: number) {
		const ceiling = Math.round(window.innerHeight * MAX_FRACTION);
		return Math.max(MIN_H, Math.min(next, ceiling));
	}

	function grabDown(event: PointerEvent) {
		if (mode !== "above" || !rootEl) return;
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		dragging = true;
		dragFrom = { y: event.clientY, h: rootEl.getBoundingClientRect().height };
		event.preventDefault();
	}

	function grabMove(event: PointerEvent) {
		if (!dragging) return;
		heightPx = clampHeight(dragFrom.h + (event.clientY - dragFrom.y));
	}

	function grabUp(event: PointerEvent) {
		if (!dragging) return;
		dragging = false;
		(event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
	}
</script>

{#if open}
	<div
		bind:this={rootEl}
		class="fireside"
		class:solo={mode === "solo"}
		class:above={mode === "above"}
		class:collapsed={mode === "above" && !bodyOpen}
		class:dragging
		style:height={mode === "above" && bodyOpen && heightPx ? `${heightPx}px` : null}
		role="region"
		aria-label="Fireside"
	>
		<header class="fs-header">
			<span class="fs-flame" aria-hidden="true"><Flame size={15} /></span>
			<div class="fs-titles">
				<span class="fs-name">Fireside</span>
				{#if mode === "solo"}
					<span class="fs-tagline">writes with you, in your words</span>
				{:else}
					<span class="fs-tagline">writes with you</span>
				{/if}
			</div>
			<div class="fs-head-actions">
				{#if mode === "above"}
					<button
						class="fs-icon-btn"
						onclick={() => (bodyOpen = !bodyOpen)}
						aria-label={bodyOpen ? "Collapse the conversation" : "Open the conversation"}
						title={bodyOpen ? "Collapse" : "Open"}
					>
						{#if bodyOpen}<ChevronDown size={15} />{:else}<ChevronUp size={15} />{/if}
					</button>
				{/if}
				<button
					class="fs-icon-btn"
					onclick={() => onclose?.()}
					aria-label="Close Fireside"
					title="Close"
				>
					<stateIcons.x size={15} />
				</button>
			</div>
		</header>

		{#if mode === "solo" || bodyOpen}
			<div class="fs-body">
				{#if !hasKey}
					<div class="fs-nokey">
						<span class="fs-nokey-flame" aria-hidden="true"><Flame size={20} /></span>
						<h3>Fireside needs a key before it can light.</h3>
						<p class="fs-nokey-copy">
							It thinks with <em>your</em> AI key, never Grove's — so a conversation costs you whatever
							your provider charges, and Grove adds nothing on top.
						</p>

						<figure class="fs-nokey-sample">
							<blockquote>
								"Start with the grove — I'll put it on the page and leave the sign in the margin."
							</blockquote>
							<figcaption>What it sounds like, once it's lit.</figcaption>
						</figure>

						<div class="fs-nokey-actions">
							<a class="fs-btn fs-btn-primary" href={AI_SETTINGS_HREF}>Add your AI key</a>
							<button class="fs-btn fs-btn-quiet" onclick={() => onclose?.()}>Not now</button>
						</div>
					</div>
				{:else if unavailable}
					<div class="fs-nokey">
						<span class="fs-nokey-flame" aria-hidden="true"><Flame size={20} /></span>
						<h3>Fireside isn't switched on here yet.</h3>
						<p class="fs-nokey-copy">
							It's on the beta deployment while it's being built. Nothing is wrong with this grove —
							there's just nothing here to light.
						</p>
						<div class="fs-nokey-actions">
							<button class="fs-btn fs-btn-quiet" onclick={() => onclose?.()}>Close</button>
						</div>
					</div>
				{:else}
					<div
						class="fs-log"
						bind:this={logEl}
						role="log"
						aria-live="polite"
						aria-label="Fireside conversation"
					>
						{#if mode === "solo" && messages.length === 0}
							<div class="fs-greeting">
								<p>The page is blank. That's the good part.</p>
								<p class="fs-greeting-sub">
									Tell me what you noticed first — I'll put it on the page as you go.
								</p>
							</div>
						{/if}

						{#each messages as message (message.id)}
							{@const receipt = receipts[message.id]}
							{#if message.role === "wisp"}
								<div class="fs-wisp-block">
									<div class="fs-turn fs-wisp"><p>{message.content}</p></div>
									{#if receipt}
										<div class="fs-receipt">
											{#if receipt.steps.length > 0}
												<button
													type="button"
													class="fs-receipt-toggle"
													aria-expanded={receipt.open === true}
													onclick={() => toggleReceipt(message.id)}
												>
													{receiptSummary(receipt.steps)}
												</button>
											{/if}
											{#if receipt.undo && !receipt.undo.undone}
												{#if receipt.steps.length > 0}
													<span class="fs-receipt-dot" aria-hidden="true">·</span>
												{/if}
												<button type="button" class="fs-link" onclick={() => undo(message.id)}>
													Undo
												</button>
											{:else if receipt.undo?.undone}
												<span class="fs-receipt-dot" aria-hidden="true">·</span>
												<span class="fs-receipt-undone">Undone</span>
											{/if}
										</div>
										{#if receipt.open && receipt.steps.length > 0}
											<ul class="fs-receipt-list">
												{#each receipt.steps as step}
													<li class:bad={step.ok === false}>
														{friendlyPast(step.name)}{#if step.summary}: {step.summary}{/if}
													</li>
												{/each}
											</ul>
										{/if}
									{/if}
								</div>
							{:else}
								<div class="fs-turn fs-user"><p>{message.content}</p></div>
							{/if}
						{/each}

						{#if thinking}
							<div class="fs-activity" role="status" aria-label="Wisp is working">
								{#if activity.length === 0}
									<div class="fs-turn fs-wisp fs-thinking">
										<span></span><span></span><span></span>
									</div>
								{:else}
									<ul class="fs-activity-list">
										{#each activity as step, index (index)}
											<li class:done={step.phase === "end"} class:bad={step.ok === false}>
												<span class="fs-activity-mark" aria-hidden="true"
													>{step.phase === "start" ? "●" : step.ok === false ? "!" : "✓"}</span
												>
												<span class="fs-activity-name">
													{step.phase === "start"
														? friendlyTool(step.name)
														: friendlyPast(step.name)}
												</span>
												{#if step.phase === "end" && step.summary}
													<span class="fs-activity-summary">{step.summary}</span>
												{/if}
											</li>
										{/each}
									</ul>
								{/if}
							</div>
						{/if}
					</div>

					{#if error}
						<p class="fs-error" role="alert">{error}</p>
					{/if}

					<div class="fs-composer">
						<div class="fs-input-row">
							<textarea
								bind:this={inputEl}
								bind:value={input}
								onkeydown={onKeydown}
								rows={mode === "solo" ? 3 : 1}
								{placeholder}
								aria-label="Message Wisp"
								disabled={starting || sessionId === null}
							></textarea>
							<button
								class="fs-send"
								onclick={() => void send()}
								disabled={!input.trim() || thinking || sessionId === null}
								aria-label="Send"
							>
								<Send size={15} />
							</button>
						</div>
						<div class="fs-hint-row">
							<p class="fs-hint">Wisp writes into the draft as you talk. Undo puts a turn back.</p>
							{#if mode === "solo"}
								<button class="fs-link fs-quiet" onclick={() => onclose?.()}>
									or start writing instead
								</button>
							{/if}
						</div>
					</div>
				{/if}
			</div>
		{/if}

		{#if mode === "above" && bodyOpen}
			<button
				type="button"
				class="fs-grabber"
				aria-label="Resize the conversation"
				title="Drag to resize"
				onpointerdown={grabDown}
				onpointermove={grabMove}
				onpointerup={grabUp}
				onpointercancel={grabUp}
				onkeydown={(e) => {
					if (e.key === "ArrowUp") {
						e.preventDefault();
						nudgeHeight(-32);
					}
					if (e.key === "ArrowDown") {
						e.preventDefault();
						nudgeHeight(32);
					}
				}}><span></span></button
			>
		{/if}
	</div>
{/if}

<style>
	.fireside {
		display: flex;
		flex-direction: column;
		min-height: 0;
		/* Arbor paints its seasonal texture above page content; the fire reads as
		   foreground, so it sits above the texture rather than through it. */
		position: relative;
		z-index: 1;
		background: var(--light-bg-primary, #fff);
		color: var(--color-text);
		border: 1px solid var(--editor-border, var(--color-border, #e3ded4));
		overflow: hidden;
	}

	/* No words yet: the fire is the editor surface. Fixed height, not min-height —
	   a conversation that grows as you talk pushes the composer down the page. */
	.fireside.solo {
		flex: 0 0 auto;
		height: 70vh;
		border-radius: 8px;
	}

	/* Words exist: the fire sits above them, inside the same frame. Kept at a
	   share of the viewport that leaves the editor a real slice — the grab handle
	   below is for pulling it taller when the conversation needs the room. */
	.fireside.above {
		height: clamp(240px, 38vh, 420px);
		border-radius: 8px 8px 0 0;
		border-bottom: none;
	}

	.fireside.above.collapsed {
		height: auto;
	}

	.fireside.dragging {
		user-select: none;
	}

	.fs-grabber {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		height: 0.5rem;
		padding: 0;
		border: none;
		border-top: 1px solid var(--editor-border, var(--color-border, #e3ded4));
		cursor: row-resize;
		background: var(--color-bg-secondary, #f5f5f5);
		touch-action: none;
	}

	.fs-grabber span {
		width: 2.25rem;
		height: 3px;
		border-radius: 999px;
		background: var(--color-border, #ddd);
		transition: background 120ms ease;
	}

	.fs-grabber:hover span,
	.fs-grabber:focus-visible span {
		background: var(--grove-accent-50);
	}

	.fs-grabber:focus-visible {
		outline: 2px solid var(--grove-accent-40);
		outline-offset: -2px;
	}

	/* ── Header ────────────────────────────────────────────────────────── */
	.fs-header {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		padding: 0.5rem 0.75rem;
		border-bottom: 1px solid var(--editor-border, var(--color-border, #e3ded4));
		background: var(--color-bg-secondary, #f5f5f5);
		font-family: system-ui, sans-serif;
		flex-shrink: 0;
	}

	.fs-flame {
		display: grid;
		place-items: center;
		width: 1.5rem;
		height: 1.5rem;
		border-radius: 999px;
		background: var(--grove-accent-12);
		color: var(--grove-accent);
		flex-shrink: 0;
	}

	.fs-titles {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
		min-width: 0;
		flex: 1;
	}

	.fs-name {
		font-size: 0.8125rem;
		font-weight: 600;
		letter-spacing: 0.01em;
	}

	.fs-tagline {
		font-size: 0.75rem;
		font-style: italic;
		color: var(--color-text-subtle);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.fs-head-actions {
		display: flex;
		gap: 0.125rem;
		flex-shrink: 0;
	}

	.fs-icon-btn {
		display: grid;
		place-items: center;
		width: 1.5rem;
		height: 1.5rem;
		border: none;
		border-radius: 0.375rem;
		background: transparent;
		color: var(--color-text-subtle);
		cursor: pointer;
	}

	.fs-icon-btn:hover {
		background: var(--grove-accent-10);
		color: var(--color-text);
	}

	/* ── Body ──────────────────────────────────────────────────────────── */
	.fs-body {
		display: flex;
		flex-direction: column;
		min-height: 0;
		flex: 1;
	}

	.fs-log {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 1rem 1.25rem 0.5rem;
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		font-family: system-ui, sans-serif;
	}

	.fs-greeting {
		padding: 1.5rem 0 1rem;
		text-align: center;
	}

	.fs-greeting p {
		margin: 0;
		font-size: 1.0625rem;
		color: var(--color-text);
	}

	.fs-greeting .fs-greeting-sub {
		margin-top: 0.375rem;
		font-size: 0.875rem;
		color: var(--color-text-subtle);
	}

	.fs-link {
		background: none;
		border: none;
		padding: 0;
		font: inherit;
		font-size: 0.8125rem;
		color: var(--grove-accent);
		text-decoration: underline;
		text-underline-offset: 2px;
		cursor: pointer;
	}

	.fs-link.fs-quiet {
		color: var(--color-text-subtle);
	}

	.fs-turn p {
		margin: 0;
		font-size: 0.875rem;
		line-height: 1.6;
		white-space: pre-wrap;
	}

	.fs-wisp-block {
		display: flex;
		flex-direction: column;
		gap: 0.3rem;
		max-width: 92%;
	}

	.fs-wisp {
		max-width: 92%;
	}

	.fs-wisp-block .fs-wisp {
		max-width: none;
	}

	.fs-user {
		align-self: flex-end;
		max-width: 86%;
		padding: 0.4375rem 0.6875rem;
		border-radius: 0.75rem 0.75rem 0.125rem 0.75rem;
		background: var(--grove-accent-10);
	}

	.fs-thinking {
		display: flex;
		gap: 0.25rem;
		padding: 0.375rem 0;
	}

	.fs-thinking span {
		width: 0.375rem;
		height: 0.375rem;
		border-radius: 999px;
		background: var(--color-text-subtle);
		animation: fs-pulse 1.2s infinite ease-in-out;
	}

	.fs-thinking span:nth-child(2) {
		animation-delay: 0.15s;
	}
	.fs-thinking span:nth-child(3) {
		animation-delay: 0.3s;
	}

	@keyframes fs-pulse {
		0%,
		100% {
			opacity: 0.3;
		}
		50% {
			opacity: 0.9;
		}
	}

	/* ── Turn receipt and live activity ────────────────────────────────── */
	.fs-receipt {
		display: flex;
		align-items: baseline;
		flex-wrap: wrap;
		gap: 0.375rem;
		font-family: system-ui, sans-serif;
		font-size: 0.6875rem;
		color: var(--color-text-subtle);
	}

	.fs-receipt .fs-link {
		font-size: 0.6875rem;
	}

	.fs-receipt-toggle {
		background: none;
		border: none;
		padding: 0;
		font: inherit;
		font-size: 0.6875rem;
		color: var(--color-text-subtle);
		cursor: pointer;
		text-align: left;
	}

	.fs-receipt-toggle:hover {
		color: var(--color-text);
		text-decoration: underline;
	}

	.fs-receipt-undone {
		font-style: italic;
	}

	.fs-receipt-list {
		list-style: none;
		margin: 0;
		padding: 0 0 0 0.55rem;
		border-left: 2px solid var(--editor-border, var(--color-border, #e3ded4));
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
		font-family: system-ui, sans-serif;
		font-size: 0.6875rem;
		color: var(--color-text-subtle);
	}

	.fs-receipt-list li.bad {
		color: var(--color-text);
	}

	.fs-activity {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		padding: 0.25rem 0;
		font-family: system-ui, sans-serif;
	}

	.fs-activity-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		font-size: 0.75rem;
		color: var(--color-text-muted);
	}

	.fs-activity-list li {
		display: flex;
		align-items: baseline;
		gap: 0.35rem;
		min-width: 0;
	}

	.fs-activity-mark {
		font-size: 0.625rem;
		color: var(--color-text-subtle);
		flex-shrink: 0;
	}

	.fs-activity-list li:not(.done) .fs-activity-mark {
		color: var(--grove-accent);
		animation: fs-pulse 1.2s infinite ease-in-out;
	}

	.fs-activity-list li.bad .fs-activity-mark {
		color: var(--color-text);
	}

	.fs-activity-name {
		flex-shrink: 0;
	}

	.fs-activity-summary {
		color: var(--color-text-subtle);
		font-size: 0.6875rem;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		min-width: 0;
	}

	/* ── Buttons ───────────────────────────────────────────────────────── */
	.fs-btn {
		display: inline-flex;
		align-items: center;
		gap: 0.3125rem;
		padding: 0.3125rem 0.625rem;
		border-radius: 0.4375rem;
		border: 1px solid var(--editor-border, var(--color-border, #e3ded4));
		background: transparent;
		color: var(--color-text);
		font: inherit;
		font-size: 0.8125rem;
		cursor: pointer;
	}

	.fs-btn:hover {
		background: var(--grove-accent-8);
		border-color: var(--grove-accent-30);
	}

	.fs-btn-primary {
		background: var(--grove-accent);
		border-color: var(--grove-accent);
		color: var(--grove-accent-foreground, #fff);
	}

	.fs-btn-primary:hover {
		background: var(--grove-accent-dark);
		border-color: var(--grove-accent-dark);
	}

	.fs-btn-quiet {
		border-color: transparent;
		color: var(--color-text-subtle);
	}

	/* ── No key yet ────────────────────────────────────────────────────── */
	.fs-nokey {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		display: flex;
		flex-direction: column;
		justify-content: center;
		align-items: flex-start;
		gap: 0.625rem;
		padding: 1.75rem 1.5rem;
		font-family: system-ui, sans-serif;
	}

	.fs-nokey-flame {
		display: grid;
		place-items: center;
		width: 2.25rem;
		height: 2.25rem;
		border-radius: 999px;
		background: var(--grove-accent-12);
		color: var(--grove-accent);
	}

	.fs-nokey h3 {
		margin: 0;
		font-size: 1.0625rem;
		font-weight: 600;
		color: var(--color-text);
	}

	.fs-nokey-copy {
		margin: 0;
		max-width: 46ch;
		font-size: 0.875rem;
		line-height: 1.6;
		color: var(--color-text-muted);
	}

	.fs-nokey-sample {
		margin: 0.25rem 0 0;
		padding: 0.75rem 0.875rem;
		border-left: 2px solid var(--grove-accent-30);
		background: var(--color-bg-secondary, #f5f5f5);
		border-radius: 0 0.375rem 0.375rem 0;
		max-width: 52ch;
	}

	.fs-nokey-sample blockquote {
		margin: 0;
		font-size: 0.8125rem;
		line-height: 1.6;
		font-style: italic;
		color: var(--color-text);
	}

	.fs-nokey-sample figcaption {
		margin-top: 0.375rem;
		font-size: 0.6875rem;
		color: var(--color-text-subtle);
	}

	.fs-nokey-actions {
		display: flex;
		gap: 0.5rem;
		align-items: center;
		margin-top: 0.375rem;
	}

	.fs-nokey-actions a.fs-btn {
		text-decoration: none;
	}

	.fs-error {
		margin: 0;
		padding: 0.5rem 1.25rem;
		font-size: 0.8125rem;
		color: var(--color-text);
		background: var(--color-bg-secondary, #f5f5f5);
		border-top: 1px solid var(--color-border, #ddd);
	}

	/* ── Composer ──────────────────────────────────────────────────────── */
	.fs-composer {
		flex-shrink: 0;
		border-top: 1px solid var(--editor-border, var(--color-border, #e3ded4));
		padding: 0.625rem 1.25rem 0.625rem;
		font-family: system-ui, sans-serif;
	}

	.fireside.above .fs-composer {
		padding: 0.4375rem 0.875rem 0.5rem;
	}

	.fs-input-row {
		display: flex;
		align-items: flex-end;
		gap: 0.4375rem;
	}

	.fs-input-row textarea {
		flex: 1;
		resize: none;
		overflow-y: auto;
		max-height: min(40vh, 280px);
		padding: 0.4375rem 0.5625rem;
		border-radius: 0.4375rem;
		border: 1px solid var(--editor-border, var(--color-border, #e3ded4));
		background: var(--light-bg-primary, #fff);
		color: var(--color-text);
		font: inherit;
		font-size: 0.875rem;
		line-height: 1.5;
	}

	.fs-input-row textarea:focus-visible {
		outline: 2px solid var(--grove-accent-40);
		outline-offset: 1px;
	}

	.fs-send {
		display: grid;
		place-items: center;
		width: 2rem;
		height: 2rem;
		border-radius: 0.4375rem;
		border: none;
		background: var(--grove-accent);
		color: var(--grove-accent-foreground, #fff);
		cursor: pointer;
	}

	.fs-send:disabled {
		opacity: 0.4;
		cursor: default;
	}

	.fs-hint-row {
		display: flex;
		justify-content: space-between;
		align-items: baseline;
		gap: 0.75rem;
		margin-top: 0.375rem;
	}

	.fs-hint {
		margin: 0;
		font-size: 0.6875rem;
		color: var(--color-text-subtle);
	}

	@media (max-width: 768px) {
		.fireside.above {
			max-height: 50%;
		}

		.fs-tagline {
			display: none;
		}

		.fs-log {
			padding: 0.75rem 0.875rem 0.375rem;
		}

		.fs-composer {
			padding: 0.5rem 0.875rem 0.5rem;
		}
	}
</style>
