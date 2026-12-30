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
	 *
	 * Two numbers, kept apart on purpose:
	 * - `requested` is what the writer asked for (within the hard floor and ceiling),
	 *   remembered through a narrow window's temporary clamp so widening gives it back;
	 * - `readout` is what is actually on screen right now, clamped to 60% of the row —
	 *   what gets persisted and what aria-valuenow reports.
	 */
	import { onMount } from "svelte";

	let { minWidth = 280, maxWidth = 640 } = $props();

	const STORAGE_KEY = "fireside-split-width";
	const STEP = 16;
	const BIG_STEP = 48;
	const MAX_SHARE = 0.6;

	let handleEl = $state<HTMLDivElement | undefined>();
	/** The width the writer asked for, within [minWidth, maxWidth]. */
	let requested = $state<number | null>(null);
	let dragging = $state(false);
	/** What is on screen right now (clamped against the row), for aria-valuenow. */
	let readout = $state<number | null>(null);
	/** The row's width, kept current so the ceiling and aria-valuemax follow layout. */
	let rowWidth = $state(0);
	let dragFrom = { x: 0, width: 0 };
	/** True once a drag has actually moved; a plain click changes nothing. */
	let dragged = false;

	/** At most 60% of the row, and never beyond the prop ceiling. */
	const ceiling = $derived(
		Math.max(
			minWidth,
			Math.min(maxWidth, rowWidth > 0 ? Math.round(rowWidth * MAX_SHARE) : maxWidth),
		),
	);

	function row(): HTMLElement | null {
		return handleEl?.parentElement ?? null;
	}

	function fireColumn(): HTMLElement | null {
		return row()?.querySelector<HTMLElement>(":scope > .fireside") ?? null;
	}

	/** Within the hard bounds a writer may set — not the row-share ceiling. */
	function hardClamp(next: number): number {
		return Math.max(minWidth, Math.min(Math.round(next), maxWidth));
	}

	function measure(): number {
		const column = fireColumn();
		const columnWidth = column?.getBoundingClientRect().width ?? 0;
		if (columnWidth > 0) return Math.round(columnWidth);
		const width = row()?.getBoundingClientRect().width ?? 0;
		return Math.round(width * 0.4) || minWidth;
	}

	function apply(next: number | null): void {
		const element = row();
		if (!element) return;
		if (next === null) {
			element.style.removeProperty("--fireside-width");
			requested = null;
			readout = null;
			return;
		}
		requested = hardClamp(next);
		readout = Math.min(requested, ceiling);
		element.style.setProperty("--fireside-width", `${readout}px`);
	}

	function persist(width: number): void {
		try {
			storage()?.setItem(STORAGE_KEY, String(width));
		} catch {
			// Storage may be unavailable (private mode); resizing still works this visit.
		}
	}

	/** `window.localStorage`, or null when storage is unavailable (private mode). */
	function storage(): Storage | null {
		try {
			return window.localStorage;
		} catch {
			return null;
		}
	}

	/** Re-measure the row and re-clamp whatever the writer asked for. */
	function sync(): void {
		const element = row();
		rowWidth = element?.getBoundingClientRect().width ?? 0;
		if (requested !== null) apply(requested);
		else readout = null;
	}

	/** Step from what is on screen, so a key moves the seam by what the writer sees. */
	function stepBy(delta: number) {
		const from = readout ?? measure();
		const next = from + delta;
		if (next > ceiling) {
			// A wider request the row's ceiling is currently hiding stays as it is —
			// stepping must not lower it to the clamped width. With no such request,
			// clamp to the ceiling so the keys can reach aria-valuemax.
			if (requested !== null && requested > ceiling) return;
			apply(ceiling);
		} else {
			apply(next);
		}
		if (readout !== null) persist(readout);
	}

	function onKeydown(event: KeyboardEvent) {
		const step = event.shiftKey ? BIG_STEP : STEP;
		switch (event.key) {
			case "ArrowLeft":
				event.preventDefault();
				stepBy(-step);
				break;
			case "ArrowRight":
				event.preventDefault();
				stepBy(step);
				break;
			case "Home":
				event.preventDefault();
				apply(minWidth);
				if (readout !== null) persist(readout);
				break;
			case "End":
				event.preventDefault();
				apply(ceiling);
				if (readout !== null) persist(readout);
				break;
			default:
				return;
		}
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
		dragged = false;
		dragFrom = { x: event.clientX, width: columnWidth > 0 ? Math.round(columnWidth) : measure() };
		readout = Math.min(dragFrom.width, ceiling);
		event.preventDefault();
	}

	function moveDrag(event: PointerEvent) {
		if (!dragging) return;
		if (event.clientX === dragFrom.x) return;
		dragged = true;
		apply(dragFrom.width + (event.clientX - dragFrom.x));
	}

	function endDrag(event: PointerEvent) {
		if (!dragging) return;
		dragging = false;
		(event.currentTarget as HTMLElement).releasePointerCapture?.(event.pointerId);
		// Only a real drag pins a width — a click on the seam changes nothing — and
		// what is persisted is what the writer can see, never an out-of-range value.
		if (dragged && readout !== null) persist(readout);
		dragged = false;
	}

	onMount(() => {
		sync();
		try {
			const stored = Number(storage()?.getItem(STORAGE_KEY) ?? NaN);
			if (Number.isFinite(stored) && stored > 0) apply(stored);
		} catch {
			// Storage off; the default width stands.
		}

		// The Arbor sidebar or the Vines gutter opening changes the row without a
		// window resize; observe the row as well as the window.
		const element = row();
		const observer =
			typeof ResizeObserver !== "undefined" && element ? new ResizeObserver(() => sync()) : null;
		if (element) observer?.observe(element);
		window.addEventListener("resize", sync);
		return () => {
			window.removeEventListener("resize", sync);
			observer?.disconnect();
		};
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
	class={["fireside-resizer", { dragging }]}
	role="separator"
	aria-orientation="vertical"
	aria-label="Resize the fire panel"
	aria-valuemin={minWidth}
	aria-valuemax={ceiling}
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
		if (readout === null) readout = requested !== null ? Math.min(requested, ceiling) : measure();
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
