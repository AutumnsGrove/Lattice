/**
 * Reading beside the fire, once for both editor pages.
 *
 * The effect has three edges worth pinning: it waits for the editor to bind, it
 * follows the split breakpoint as the window resizes, and it never overrides a
 * mode the writer picked while the fire was open.
 */

import { render, waitFor } from "@testing-library/svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import Host from "./auto-reading.test.svelte";
import type { EditorMode, FiresideEditor } from "./auto-reading.svelte";

/** jsdom has no matchMedia; this one lets a test cross the breakpoint. */
function stubMatchMedia(initial: boolean) {
	let matches = initial;
	const listeners = new Set<(event: MediaQueryListEvent) => void>();
	const original = window.matchMedia;

	window.matchMedia = ((_query: string) => ({
		get matches() {
			return matches;
		},
		media: "(min-width: 1080px)",
		onchange: null,
		addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
			listeners.add(listener);
		},
		removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
			listeners.delete(listener);
		},
		addListener: () => {},
		removeListener: () => {},
		dispatchEvent: () => false,
	})) as unknown as typeof window.matchMedia;

	return {
		cross(next: boolean) {
			matches = next;
			for (const listener of [...listeners]) {
				listener({ matches: next } as MediaQueryListEvent);
			}
		},
		restore() {
			window.matchMedia = original;
		},
	};
}

function fakeEditor(start: EditorMode = "write") {
	let mode = start;
	const setMode = vi.fn<(next: EditorMode, options?: { persist?: boolean }) => void>((next) => {
		mode = next;
	});
	const editor: FiresideEditor = {
		getMode: () => mode,
		setMode,
	};
	return {
		editor,
		setMode,
		switchTo: (next: EditorMode) => {
			mode = next;
		},
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe("useFiresideAutoReading", () => {
	it("switches to preview without persisting, and puts the old mode back on close", async () => {
		const media = stubMatchMedia(true);
		const { editor, setMode } = fakeEditor("write");
		const { rerender } = render(Host, { props: { open: true, content: "words", editor } });

		await waitFor(() => expect(setMode).toHaveBeenCalledWith("preview", { persist: false }));

		await rerender({ open: false, content: "words", editor });
		await waitFor(() => expect(setMode).toHaveBeenLastCalledWith("write", { persist: false }));

		media.restore();
	});

	it("leaves a mode the writer picked while the fire was open alone", async () => {
		const media = stubMatchMedia(true);
		const { editor, setMode, switchTo } = fakeEditor("write");
		const { rerender } = render(Host, { props: { open: true, content: "words", editor } });

		await waitFor(() => expect(setMode).toHaveBeenCalledTimes(1));
		switchTo("split");

		await rerender({ open: false, content: "words", editor });
		// One auto-switch, no restore: split is the writer's choice, not ours.
		expect(setMode).toHaveBeenCalledTimes(1);

		media.restore();
	});

	it("waits for the editor to bind before switching", async () => {
		const media = stubMatchMedia(true);
		const { editor, setMode } = fakeEditor("write");
		const { rerender } = render(Host, { props: { open: true, content: "words", editor: null } });

		expect(setMode).not.toHaveBeenCalled();

		await rerender({ open: true, content: "words", editor });
		await waitFor(() => expect(setMode).toHaveBeenCalledWith("preview", { persist: false }));

		media.restore();
	});

	it("does nothing on a narrow screen and follows the breakpoint when it widens", async () => {
		const media = stubMatchMedia(false);
		const { editor, setMode } = fakeEditor("write");
		render(Host, { props: { open: true, content: "words", editor } });

		expect(setMode).not.toHaveBeenCalled();

		media.cross(true);
		await waitFor(() => expect(setMode).toHaveBeenCalledWith("preview", { persist: false }));

		media.cross(false);
		await waitFor(() => expect(setMode).toHaveBeenLastCalledWith("write", { persist: false }));

		media.restore();
	});

	it("stays out of the way on a blank page", async () => {
		const media = stubMatchMedia(true);
		const { editor, setMode } = fakeEditor("write");
		render(Host, { props: { open: true, content: "   ", editor } });

		expect(setMode).not.toHaveBeenCalled();

		media.restore();
	});
});
