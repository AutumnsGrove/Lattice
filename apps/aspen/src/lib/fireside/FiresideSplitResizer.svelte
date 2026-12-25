<script lang="ts">
	/**
	 * The vertical handle between the fire and the editor in the wide-screen split.
	 *
	 * Drag it (or use ←/→, Shift for bigger steps, Home/End for the ends) to resize the
	 * fire column; double-click returns to the default 40%. The width is remembered in
	 * localStorage so a writer's split stays theirs across visits, and it never
	 * exceeds 60% of the row or the `maxWidth` prop, so the editor cannot be crowded out.
	 *
	 * The handle writes `--fireside-width` on its parent (`.editor-section`), which
	 * `app.css` reads for the fire column — the pages themselves hold no state.
	 */
	import { onMount } from "svelte";

	let { minWidth = 280, maxWidth = 640 } = $props();

	const STORAGE_KEY = "fireside-split-width";
	const STEP = 16;
	const BIG_STEP = 48;
	const MAX_SHARE = 0.6;

	let handleEl = $state<HTMLDivElement | undefined>();
	/** The width the writer asked for — kept even while a narrow window clamps it. */
	let custom = $state<number | null>(null);
	let dragging = $state(false);
	/** What is actually on screen right now (clamped), for aria-valuenow. */
	let readout = $state<number | null>(null);
	let dragFrom = { x: 0, width: 0 };

	function row(): HTMLElement | null {
		return handleEl?.parentElement ?? null;
	}

	function fireColumn(): HTMLElement | null {
		return row()?.querySelector<HTMLElement>(":scope > .fireside") ?? null;
	}

	function ceiling(): number {
		const rowWidth = row()?.getBoundingClientRect().width ?? 0;
		// With no layout yet (or in tests) the prop ceiling is the answer.
		const share = rowWidth > 0 ? Math.round(rowWidth * MAX_SHARE) : maxWidth;
		return Math.max(minWidth, Math.min(maxWidth, share));
	}

	function clamp(next: number): number {
		return Math.max(minWidth, Math.min(Math.round(next), ceiling()));
	}

	function measure(): number {
		const column = fireColumn();
		const columnWidth = column?.getBoundingClientRect().width ?? 0;
		if (columnWidth > 0) return Math.round(columnWidth);
		const rowWidth = row()?.getBoundingClientRect().width ?? 0;
		return Math.round(rowWidth * 0.4) || minWidth;
	}

	function apply(next: number | null): void {
		const element = row();
		if (!element) return;
		if (next === null) {
			element.style.removeProperty("--fireside-width");
			custom = null;
			readout = null;
			return;
		}
		const width = clamp(next);
		custom = Math.round(next);
		readout = width;
		element.style.setProperty("--fireside-width", `${width}px`);
	}

	/** `window.localStorage`, or null when storage is unavailable (private mode). */
	function storage(): Storage | null {
		try {
			return window.localStorage;
		} catch {
			return null;
		}
	}

	function persist(width: number): void {
		try {
			storage()?.setItem(STORAGE_KEY, String(width));
		} catch {
			// Storage may be unavailable (private mode); resizing still works this visit.
		}
	}

	function onKeydown(event: KeyboardEvent) {
		const step = event.shiftKey ? BIG_STEP : STEP;
		const from = custom ?? measure();
		switch (event.key) {
			case "ArrowLeft":
				event.preventDefault();
				apply(from - step);
				break;
			case "ArrowRight":
				event.preventDefault();
				apply(from + step);
				break;
			case "Home":
				event.preventDefault();
				apply(minWidth);
				break;
			case "End":
				event.preventDefault();
				apply(ceiling());
				break;
			default:
				return;
		}
		if (custom !== null) persist(custom);
	}

	function reset() {
		try {
			storage()?.removeItem(STORAGE_KEY);
		} catch {
			// Storage off; nothing to clear.
		}
		apply(null);
	}

	function startDrag(event: PointerEvent) {
		const column = fireColumn();
		const columnWidth = column?.getBoundingClientRect().width ?? 0;
		(event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
		dragging = true;
		dragFrom = { x: event.clientX, width: columnWidth > 0 ? Math.round(columnWidth) : measure() };
		readout = dragFrom.width;
		event.preventDefault();
	}

	function moveDrag(event: PointerEvent) {
		if (!dragging) return;
		apply(dragFrom.width + (event.clientX - dragFrom.x));
	}

	function endDrag(event: PointerEvent) {
		if (!dragging) return;
		dragging = false;
		(event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId);
		if (custom !== null) persist(custom);
	}

	onMount(() => {
		try {
			const stored = Number(storage()?.getItem(STORAGE_KEY) ?? NaN);
			if (Number.isFinite(stored) && stored > 0) apply(stored);
		} catch {
			// Storage off; the default width stands.
		}

		// A narrower window clamps a custom width against the new row, and a wider one
		// gives the writer their width back — `custom` keeps what they asked for. The
		// default clamp in CSS already follows the window on its own.
		const onResize = () => {
			if (custom !== null) apply(custom);
			else readout = null;
		};
		window.addEventListener("resize", onResize);
		return () => window.removeEventListener("resize", onResize);
	});

	// While dragging, the whole page shows the resize cursor and nothing selects.
	$effect(() => {
		if (typeof document === "undefined") return;
		document.body.classList.toggle("fireside-resizing", dragging);
		return () => document.body.classList.remove("fireside-resizing");
	});
</script>

<!-- A window-splitter separator: focusable by design (WAI-ARIA APG), which is
     why it is a div with a tabindex rather than a button. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
	bind:this={handleEl}
	class="fireside-resizer"
	class:dragging
	role="separator"
	aria-orientation="vertical"
	aria-label="Resize the fire panel"
	aria-valuemin={minWidth}
	aria-valuemax={maxWidth}
	aria-valuenow={readout ?? undefined}
	tabindex="0"
	title="Drag to resize · double-click to reset"
	onpointerdown={startDrag}
	onpointermove={moveDrag}
	onpointerup={endDrag}
	onpointercancel={endDrag}
	onkeydown={onKeydown}
	ondblclick={reset}
	onfocus={() => {
		if (readout === null) readout = custom ?? measure();
	}}
>
	<span aria-hidden="true"></span>
</div>

<style>
	.fireside-resizer {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 0.5rem;
		flex: 0 0 auto;
		cursor: col-resize;
		touch-action: none;
		background: var(--color-bg-secondary, #f5f5f5);
		border-top: 1px solid var(--editor-border, var(--color-border, #e3ded4));
		border-bottom: 1px solid var(--editor-border, var(--color-border, #e3ded4));
		position: relative;
		z-index: 2;
	}

	.fireside-resizer span {
		width: 3px;
		height: 2.25rem;
		border-radius: 999px;
		background: var(--color-border, #ddd);
		transition: background 120ms ease;
	}

	.fireside-resizer:hover span,
	.fireside-resizer:focus-visible span,
	.fireside-resizer.dragging span {
		background: var(--grove-accent-50);
	}

	.fireside-resizer:focus-visible {
		outline: 2px solid var(--grove-accent-40);
		outline-offset: -2px;
	}
</style>
