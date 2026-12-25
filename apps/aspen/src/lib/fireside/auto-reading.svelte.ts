/**
 * Reading beside the fire: the shared effect for both editor pages.
 *
 * Beside the words on a wide screen, the editor column is narrow — show the
 * rendered reading view by default rather than raw markdown with line numbers.
 * If the writer switched modes while the fire was open, their choice stands;
 * otherwise closing the fire puts the view they had before back.
 *
 * This lived twice, once in `garden/new` and once in `garden/edit/[slug]`, and a
 * fix to one kept missing the other (the breakpoint listener and the wait for
 * the editor to bind both started out in only one copy). One helper, called from
 * both pages.
 */

export type EditorMode = "write" | "split" | "preview";

/** The part of the editor's ref this effect needs. */
export interface FiresideEditor {
	getMode?(): EditorMode;
	setMode?(mode: EditorMode, options?: { persist?: boolean }): void;
}

export interface UseFiresideAutoReading {
	/** Whether the fire panel is open. */
	open: () => boolean;
	/** The draft's markdown — the split only exists when there are words. */
	content: () => string;
	/** The editor ref, or null before it binds. */
	editor: () => FiresideEditor | null;
}

/** The width at or above which the fire sits beside the editor (matches app.css). */
export const FIRESIDE_SPLIT_QUERY = "(min-width: 1080px)";

export function useFiresideAutoReading({ open, content, editor }: UseFiresideAutoReading): void {
	/** Remembered so a writer's own mode choice is not overridden on close. */
	let autoReading = false;
	let modeBeforeFire: EditorMode | null = null;

	/** Track the split breakpoint reactively so resizing across it re-runs the effect. */
	let wide = $state(false);
	$effect(() => {
		if (typeof window === "undefined") return;
		const query = window.matchMedia(FIRESIDE_SPLIT_QUERY);
		wide = query.matches;
		const onChange = (event: MediaQueryListEvent) => {
			wide = event.matches;
		};
		query.addEventListener("change", onChange);
		return () => query.removeEventListener("change", onChange);
	});

	$effect(() => {
		const sideBySide = open() && content().trim().length > 0 && wide;
		const ref = editor();

		if (sideBySide && !autoReading) {
			// Wait for the editor to be bound; this effect re-runs when it appears.
			if (!ref) return;
			const current = ref.getMode?.() ?? "write";
			if (current !== "preview") {
				modeBeforeFire = current;
				ref.setMode?.("preview", { persist: false });
			}
			autoReading = true;
		} else if (!sideBySide && autoReading) {
			if (modeBeforeFire && ref?.getMode?.() === "preview") {
				ref?.setMode?.(modeBeforeFire, { persist: false });
			}
			modeBeforeFire = null;
			autoReading = false;
		}
	});
}
