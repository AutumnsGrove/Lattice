/**
 * The drag handle between the fire and the editor.
 *
 * It writes `--fireside-width` on its parent (the `.editor-section`), remembers the
 * width in localStorage, and answers the keyboard: ←/→ step, Shift for larger steps,
 * Home/End for the ends, double-click to go back to the default.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/svelte";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Host from "./FiresideSplitResizer.test.svelte";

const KEY = "fireside-split-width";

/**
 * This jsdom has no `localStorage` (Node's own WebStorage global shadows it), so
 * the test brings an in-memory one — same interface the browser gives the component.
 */
function memoryStorage(): Storage {
	const map = new Map<string, string>();
	return {
		get length() {
			return map.size;
		},
		clear: () => map.clear(),
		getItem: (key: string) => map.get(key) ?? null,
		key: (index: number) => [...map.keys()][index] ?? null,
		removeItem: (key: string) => {
			map.delete(key);
		},
		setItem: (key: string, value: string) => {
			map.set(key, String(value));
		},
	};
}

beforeEach(() => {
	Object.defineProperty(window, "localStorage", {
		value: memoryStorage(),
		configurable: true,
		writable: true,
	});
});

function stubRect(element: Element, width: number) {
	element.getBoundingClientRect = () =>
		({
			width,
			height: 400,
			top: 0,
			left: 0,
			right: width,
			bottom: 400,
			x: 0,
			y: 0,
			toJSON: () => ({}),
		}) as DOMRect;
}

function setup(rowWidth = 1200, fireWidth = 480) {
	const { container } = render(Host);
	const row = container.querySelector(".row") as HTMLElement;
	const fire = container.querySelector(".fireside") as HTMLElement;
	stubRect(row, rowWidth);
	stubRect(fire, fireWidth);
	window.dispatchEvent(new Event("resize"));
	const handle = screen.getByRole("separator");
	return { container, row, fire, handle };
}

afterEach(() => {
	window.localStorage.clear();
	vi.restoreAllMocks();
});

describe("FiresideSplitResizer", () => {
	it("is a focusable vertical separator with the width bounds", () => {
		const { handle } = setup();
		expect(handle.getAttribute("aria-orientation")).toBe("vertical");
		expect(handle.getAttribute("aria-valuemin")).toBe("280");
		expect(handle.getAttribute("aria-valuemax")).toBe("640");
		expect(handle.getAttribute("tabindex")).toBe("0");
	});

	it("restores a remembered width on mount", () => {
		window.localStorage.setItem(KEY, "420");
		const { row } = setup();
		expect(row.style.getPropertyValue("--fireside-width")).toBe("420px");
	});

	it("steps with the arrow keys and remembers the width", async () => {
		const { row, handle } = setup();
		await fireEvent.focus(handle);
		await fireEvent.keyDown(handle, { key: "ArrowRight" });
		expect(row.style.getPropertyValue("--fireside-width")).toBe("496px");
		expect(window.localStorage.getItem(KEY)).toBe("496");

		await fireEvent.keyDown(handle, { key: "ArrowLeft", shiftKey: true });
		expect(row.style.getPropertyValue("--fireside-width")).toBe("448px");
	});

	it("jumps to the ends and stops at the 60% ceiling", async () => {
		const { row, handle } = setup(800, 320);
		await fireEvent.focus(handle);
		await fireEvent.keyDown(handle, { key: "End" });
		expect(row.style.getPropertyValue("--fireside-width")).toBe("480px");

		await fireEvent.keyDown(handle, { key: "ArrowRight" });
		expect(row.style.getPropertyValue("--fireside-width")).toBe("480px");

		await fireEvent.keyDown(handle, { key: "Home" });
		expect(row.style.getPropertyValue("--fireside-width")).toBe("280px");
	});

	it("drags the seam and persists on release", async () => {
		const { row, handle } = setup();
		await fireEvent.pointerDown(handle, { clientX: 500, pointerId: 1 });
		expect(document.body.classList.contains("fireside-resizing")).toBe(true);

		await fireEvent.pointerMove(handle, { clientX: 540, pointerId: 1 });
		expect(row.style.getPropertyValue("--fireside-width")).toBe("520px");
		expect(window.localStorage.getItem(KEY)).toBeNull();

		await fireEvent.pointerUp(handle, { clientX: 540, pointerId: 1 });
		expect(window.localStorage.getItem(KEY)).toBe("520");
		expect(document.body.classList.contains("fireside-resizing")).toBe(false);
	});

	it("stops at the floor when dragged past it, and keys still move the seam", async () => {
		const { row, handle } = setup();
		await fireEvent.pointerDown(handle, { clientX: 500, pointerId: 1 });
		await fireEvent.pointerMove(handle, { clientX: 0, pointerId: 1 });
		expect(row.style.getPropertyValue("--fireside-width")).toBe("280px");
		await fireEvent.pointerUp(handle, { clientX: 0, pointerId: 1 });

		// The clamped width is what is remembered — not the negative drag position.
		expect(window.localStorage.getItem(KEY)).toBe("280");

		await fireEvent.keyDown(handle, { key: "ArrowRight" });
		expect(row.style.getPropertyValue("--fireside-width")).toBe("296px");
	});

	it("stops at the 60% ceiling when dragged past it, remembering the clamped width", async () => {
		const { row, handle } = setup(800, 320);
		await fireEvent.pointerDown(handle, { clientX: 500, pointerId: 1 });
		await fireEvent.pointerMove(handle, { clientX: 900, pointerId: 1 });
		expect(row.style.getPropertyValue("--fireside-width")).toBe("480px");
		await fireEvent.pointerUp(handle, { clientX: 900, pointerId: 1 });

		expect(window.localStorage.getItem(KEY)).toBe("480");

		await fireEvent.keyDown(handle, { key: "ArrowLeft" });
		expect(row.style.getPropertyValue("--fireside-width")).toBe("464px");
	});

	it("a click on the seam with no drag pins nothing", async () => {
		const { row, handle } = setup(1200, 480);
		await fireEvent.pointerDown(handle, { clientX: 500, pointerId: 1 });
		await fireEvent.pointerUp(handle, { clientX: 500, pointerId: 1 });

		expect(row.style.getPropertyValue("--fireside-width")).toBe("");
		expect(window.localStorage.getItem(KEY)).toBeNull();
	});

	it("keeps a wider request when the row's ceiling blocks a right step", async () => {
		window.localStorage.setItem(KEY, "520");
		const { row, handle } = setup(700, 420);
		// The stored 520 is clamped to the row's 420 ceiling for display.
		expect(row.style.getPropertyValue("--fireside-width")).toBe("420px");

		await fireEvent.focus(handle);
		await fireEvent.keyDown(handle, { key: "ArrowRight" });
		expect(row.style.getPropertyValue("--fireside-width")).toBe("420px");

		// Widening the window gives back the 520 the writer had, not 436.
		stubRect(row, 1200);
		window.dispatchEvent(new Event("resize"));
		expect(row.style.getPropertyValue("--fireside-width")).toBe("520px");
	});

	it("clamps a step up to the ceiling when there is no wider request to keep", async () => {
		window.localStorage.setItem(KEY, "600");
		const { row, handle } = setup(1250, 600);
		await fireEvent.focus(handle);

		// 600 + 48 passes the 640 ceiling: the seam should land on it, not stop short.
		await fireEvent.keyDown(handle, { key: "ArrowRight", shiftKey: true });
		expect(row.style.getPropertyValue("--fireside-width")).toBe("640px");
		expect(window.localStorage.getItem(KEY)).toBe("640");
	});

	it("reports the row's real ceiling as aria-valuemax, following layout changes", async () => {
		const { row, handle } = setup(800, 320);
		await waitFor(() => expect(handle.getAttribute("aria-valuemax")).toBe("480"));

		stubRect(row, 1200);
		window.dispatchEvent(new Event("resize"));
		await waitFor(() => expect(handle.getAttribute("aria-valuemax")).toBe("640"));
	});

	it("gives the writer their width back when the window widens again", async () => {
		const { row, handle } = setup();
		await fireEvent.pointerDown(handle, { clientX: 500, pointerId: 1 });
		await fireEvent.pointerMove(handle, { clientX: 540, pointerId: 1 });
		await fireEvent.pointerUp(handle, { clientX: 540, pointerId: 1 });
		expect(row.style.getPropertyValue("--fireside-width")).toBe("520px");

		// A narrow window clamps the column to 60% of the row...
		stubRect(row, 700);
		await fireEvent(window, new Event("resize"));
		expect(row.style.getPropertyValue("--fireside-width")).toBe("420px");

		// ...and widening restores the width the writer chose, not the clamp.
		stubRect(row, 1200);
		await fireEvent(window, new Event("resize"));
		expect(row.style.getPropertyValue("--fireside-width")).toBe("520px");
		expect(window.localStorage.getItem(KEY)).toBe("520");
	});

	it("double-click goes back to the default width", async () => {
		window.localStorage.setItem(KEY, "500");
		const { row, handle } = setup();
		expect(row.style.getPropertyValue("--fireside-width")).toBe("500px");

		await fireEvent.dblClick(handle);
		expect(row.style.getPropertyValue("--fireside-width")).toBe("");
		expect(window.localStorage.getItem(KEY)).toBeNull();
	});
});
