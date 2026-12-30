/**
 * Draft Manager Tests
 *
 * Covers the two ways a draft restore goes wrong:
 * - every document sharing one draft key, so a page offers another page's draft
 * - a restore or discard that can't be taken back, and a discard that leaves
 *   the server copy behind to be offered again on the next load
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("#lib/utils/api.js", () => ({
	apiRequest: vi.fn(() => Promise.resolve({})),
}));

import { apiRequest } from "#lib/utils/api.js";
import { useDraftManager, type StoredDraft } from "./useDraftManager.svelte";

const mockedApiRequest = vi.mocked(apiRequest);

function seedDraft(key: string, draft: Partial<StoredDraft> = {}) {
	const stored: StoredDraft = {
		content: "saved draft content",
		savedAt: new Date("2026-01-01T00:00:00Z").toISOString(),
		...draft,
	};
	localStorage.setItem(`draft:${key}`, JSON.stringify(stored));
}

describe("useDraftManager", () => {
	beforeEach(() => {
		localStorage.clear();
		mockedApiRequest.mockClear();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	describe("happy", () => {
		it("reads the key when it is used, so a slug filled after mount still gets its own draft", () => {
			// Route state: slug is "" when the editor is created, filled by an
			// $effect after mount — the shape that broke every Arbor page editor.
			let slug = "";
			let content = "projects content";
			const projectsManager = useDraftManager({
				draftKey: () => (slug ? `page-${slug}` : null),
				getContent: () => content,
				setContent: (c) => (content = c),
			});
			slug = "projects";
			projectsManager.init("projects content");
			projectsManager.saveDraft();

			expect(localStorage.getItem("draft:page-projects")).not.toBeNull();
			expect(localStorage.getItem("draft:page-")).toBeNull();

			// Another page's manager must not be offered the projects draft
			slug = "home";
			content = "home content";
			const homeManager = useDraftManager({
				draftKey: () => (slug ? `page-${slug}` : null),
				getContent: () => content,
				setContent: (c) => (content = c),
			});
			homeManager.init("home content");

			expect(homeManager.draftRestorePrompt).toBe(false);
		});

		it("offers a restore prompt for a draft that differs from the saved content", () => {
			seedDraft("page-projects", { content: "unsaved words" });
			let content = "saved words";
			const manager = useDraftManager({
				draftKey: "page-projects",
				getContent: () => content,
				setContent: (c) => (content = c),
			});

			manager.init("saved words");

			expect(manager.draftRestorePrompt).toBe(true);
			expect(manager.storedDraft?.content).toBe("unsaved words");
		});

		it("undoes a restore, putting back what was in the editor and re-offering the draft", () => {
			seedDraft("page-projects", { content: "draft content" });
			let content = "projects content";
			const manager = useDraftManager({
				draftKey: "page-projects",
				getContent: () => content,
				setContent: (c) => (content = c),
			});
			manager.init("projects content");

			manager.restoreDraft();
			expect(content).toBe("draft content");
			expect(manager.draftRestorePrompt).toBe(false);
			expect(manager.undo).toMatchObject({ kind: "restore", content: "projects content" });

			manager.undoLast();
			expect(content).toBe("projects content");
			expect(manager.draftRestorePrompt).toBe(true);
			expect(manager.storedDraft?.content).toBe("draft content");
			expect(manager.undo).toBeNull();
		});

		it("undoes a discard, writing the draft back and offering it again", () => {
			seedDraft("page-projects", { content: "unsaved words" });
			let content = "projects content";
			const manager = useDraftManager({
				draftKey: "page-projects",
				getContent: () => content,
				setContent: (c) => (content = c),
			});
			manager.init("projects content");

			manager.discardDraft();
			expect(manager.draftRestorePrompt).toBe(false);
			expect(localStorage.getItem("draft:page-projects")).toBeNull();
			expect(manager.undo).toMatchObject({ kind: "discard", content: "unsaved words" });

			manager.undoLast();
			expect(manager.draftRestorePrompt).toBe(true);
			expect(manager.storedDraft?.content).toBe("unsaved words");
			expect(JSON.parse(localStorage.getItem("draft:page-projects")!).content).toBe(
				"unsaved words",
			);
		});

		it("deletes the server draft when a draft is cleared, so it can't be offered again", () => {
			const manager = useDraftManager({
				draftKey: "edit-my-post",
				serverSlug: "edit-my-post",
			});

			manager.clearDraft();

			expect(mockedApiRequest).toHaveBeenCalledWith("/api/drafts/edit-my-post", {
				method: "DELETE",
			});
		});
	});

	describe("bad", () => {
		it("does nothing when restoring with no draft stored", () => {
			let content = "projects content";
			const manager = useDraftManager({
				draftKey: "page-projects",
				getContent: () => content,
				setContent: (c) => (content = c),
			});
			manager.init("projects content");

			manager.restoreDraft();

			expect(content).toBe("projects content");
			expect(manager.undo).toBeNull();
		});

		it("does nothing when undoing with nothing to undo", () => {
			let content = "projects content";
			const manager = useDraftManager({
				draftKey: "page-projects",
				getContent: () => content,
				setContent: (c) => (content = c),
			});
			manager.init("projects content");

			manager.undoLast();

			expect(content).toBe("projects content");
			expect(manager.draftRestorePrompt).toBe(false);
		});

		it("does not save a draft without a key", () => {
			let content = "uncareted";
			const manager = useDraftManager({
				draftKey: null,
				getContent: () => content,
				setContent: (c) => (content = c),
			});
			manager.init("uncareted");
			manager.saveDraft();

			expect(localStorage.length).toBe(0);
		});
	});

	describe("sad", () => {
		it("survives a corrupt local draft instead of throwing", () => {
			localStorage.setItem("draft:page-projects", "{not json");
			const manager = useDraftManager({ draftKey: "page-projects" });

			expect(() => manager.init("projects content")).not.toThrow();
			expect(manager.draftRestorePrompt).toBe(false);
		});

		it("stays quiet when the draft matches the saved content already on screen", () => {
			seedDraft("page-projects", { content: "same words" });
			const manager = useDraftManager({ draftKey: "page-projects" });

			manager.init("same words");

			expect(manager.draftRestorePrompt).toBe(false);
		});

		it("does not throw when the server draft delete fails", async () => {
			mockedApiRequest.mockRejectedValueOnce(new Error("network down"));
			const manager = useDraftManager({
				draftKey: "edit-my-post",
				serverSlug: "edit-my-post",
			});

			expect(() => manager.clearDraft()).not.toThrow();
			await Promise.resolve();
		});
	});
});
