/**
 * Draft Manager Composable
 * Handles auto-saving drafts to localStorage and server (TenantDO)
 */

import { apiRequest } from "#lib/utils/api.js";

const AUTO_SAVE_DELAY = 5000; // 5 seconds

/**
 * Force-save heartbeat: flushes unsaved content on a fixed interval,
 * independent of the debounce above. The debounce only fires after a pause
 * in typing — a long, uninterrupted burst of typing that gets cut off
 * (tab killed, browser crash) never triggers it and can lose everything
 * written since the last pause. This is the backstop for that case.
 */
const FORCE_SAVE_INTERVAL_MS = 15_000; // 15 seconds

export interface DraftMetadata {
	title?: string;
	description?: string;
	tags?: string[];
}

export interface StoredDraft {
	content: string;
	savedAt: string;
	metadata?: DraftMetadata;
}

/**
 * A draft key can be a plain value or a getter. Getters are read at every use
 * instead of being snapshotted when the composable is created — route editors
 * fill their slug from an `$effect` after mount, so a plain value is still
 * empty at setup and every document ends up sharing one draft.
 */
export type DraftKeySource = string | null | (() => string | null | undefined);

export interface DraftManagerOptions {
	/** Unique key for localStorage */
	draftKey?: DraftKeySource;
	/** Function to get current content */
	getContent?: () => string;
	/** Function to set content */
	setContent?: (content: string) => void;
	/** Callback when draft is restored */
	onDraftRestored?: (draft: StoredDraft) => void;
	/** Whether editor is readonly */
	readonly?: boolean;
	/** Function to get current metadata (title, description, tags) */
	getMetadata?: () => DraftMetadata;
	/** Server-side draft slug for cross-device sync (null disables server sync) */
	serverSlug?: DraftKeySource;
}

/**
 * The last restore or discard, kept so the writer can undo it.
 * - `restore`: `content` is what was in the editor before the draft replaced it
 * - `discard`: `content` is the draft that was thrown away
 */
export interface DraftUndo {
	kind: "restore" | "discard";
	content: string;
	savedAt?: string;
	metadata?: DraftMetadata;
}

export type SaveStatus = "idle" | "saving" | "saved";
export type ServerSyncStatus = "idle" | "syncing" | "synced" | "error";

export interface DraftManager {
	readonly hasDraft: boolean;
	readonly draftRestorePrompt: boolean;
	readonly storedDraft: StoredDraft | null;
	readonly lastSavedContent: string;
	readonly saveStatus: SaveStatus;
	readonly serverSyncStatus: ServerSyncStatus;
	init: (initialContent: string) => void;
	scheduleSave: (content: string) => void;
	saveDraft: () => void;
	clearDraft: () => void;
	restoreDraft: () => void;
	discardDraft: () => void;
	getStatus: () => { hasDraft: boolean; storedDraft: StoredDraft | null };
	hasUnsavedChanges: (content: string) => boolean;
	flushSave: () => void;
	cleanup: () => void;
	/** The restore or discard that can still be undone, if any */
	readonly undo: DraftUndo | null;
	undoLast: () => void;
	clearUndo: () => void;
}

/**
 * Get or create a stable device ID for cross-device draft conflict detection.
 * Stored in localStorage so it persists across sessions on the same device.
 */
function getDeviceId(): string {
	const key = "grove-device-id";
	let id = localStorage.getItem(key);
	if (!id) {
		id = crypto.randomUUID();
		localStorage.setItem(key, id);
	}
	return id;
}

/**
 * Creates a draft manager with Svelte 5 runes
 */
export function useDraftManager(options: DraftManagerOptions = {}): DraftManager {
	const { getContent, setContent, onDraftRestored, readonly, getMetadata } = options;

	function readKey(source: DraftKeySource | undefined): string | null {
		if (typeof source === "function") return source() || null;
		return source || null;
	}

	const currentDraftKey = () => readKey(options.draftKey);
	const currentServerSlug = () => readKey(options.serverSlug);

	let lastSavedContent = $state("");
	// NOT $state — timer handles are cleanup bookkeeping, not reactive state.
	// Using $state here causes infinite loops: the auto-save $effect calls
	// scheduleSave() which reads/writes the timer, re-triggering the effect,
	// which aborts Svelte's flush cycle and prevents DOM updates (bind:value
	// on the textarea never applies). Same fix as debounceTimer in MarkdownEditor.
	let draftSaveTimer: ReturnType<typeof setTimeout> | null = null;
	let hasDraft = $state(false);
	let draftRestorePrompt = $state(false);
	let storedDraft = $state<StoredDraft | null>(null);
	let undo = $state<DraftUndo | null>(null);
	let saveStatus = $state<SaveStatus>("idle");
	let serverSyncStatus = $state<ServerSyncStatus>("idle");
	// NOT $state — same reason as draftSaveTimer above
	let savedConfirmTimer: ReturnType<typeof setTimeout> | null = null;
	// NOT $state — same reason as draftSaveTimer above
	let forceSaveInterval: ReturnType<typeof setInterval> | null = null;

	function saveDraft(): void {
		const key = currentDraftKey();
		if (!key || readonly || !getContent) return;

		const content = getContent();
		const metadata = getMetadata?.();
		saveStatus = "saving";
		try {
			const draft: StoredDraft = {
				content,
				savedAt: new Date().toISOString(),
				metadata,
			};
			localStorage.setItem(`draft:${key}`, JSON.stringify(draft));
			lastSavedContent = content;
			hasDraft = true;
			saveStatus = "saved";

			// Clear "saved" status after 2 seconds
			if (savedConfirmTimer) clearTimeout(savedConfirmTimer);
			savedConfirmTimer = setTimeout(() => {
				saveStatus = "idle";
			}, 2000);

			// Fire-and-forget server sync after localStorage save
			syncToServer(content, metadata);
		} catch (e) {
			console.warn("Failed to save draft:", e);
			saveStatus = "idle";
		}
	}

	/**
	 * Sync draft to server via PUT /api/drafts/{slug}.
	 * Non-blocking — localStorage is the source of truth,
	 * server sync is additive for cross-device durability.
	 */
	async function syncToServer(content: string, metadata?: DraftMetadata): Promise<void> {
		const slug = currentServerSlug();
		if (!slug) return;

		serverSyncStatus = "syncing";
		try {
			const deviceId = getDeviceId();
			await apiRequest(`/api/drafts/${encodeURIComponent(slug)}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					content,
					metadata: {
						title: metadata?.title || "Untitled",
						description: metadata?.description,
						tags: metadata?.tags,
					},
					deviceId,
				}),
			});
			serverSyncStatus = "synced";
		} catch (e) {
			console.warn("Server draft sync failed (local draft is safe):", e);
			serverSyncStatus = "error";
		}
	}

	/**
	 * Best-effort server sync during page unload using sendBeacon.
	 * sendBeacon always sends POST (can't set method), so the API
	 * needs a POST handler that delegates to the same upsert logic.
	 * CSRF is covered by origin-based fallback in hooks.server.ts.
	 */
	function beaconSyncToServer(): void {
		const slug = currentServerSlug();
		if (!slug || !getContent) return;

		try {
			const deviceId = getDeviceId();
			const content = getContent();
			const metadata = getMetadata?.();
			const blob = new Blob(
				[
					JSON.stringify({
						content,
						metadata: {
							title: metadata?.title || "Untitled",
							description: metadata?.description,
							tags: metadata?.tags,
						},
						deviceId,
					}),
				],
				{ type: "application/json" },
			);
			navigator.sendBeacon(`/api/drafts/${encodeURIComponent(slug)}`, blob);
		} catch {
			// Best-effort — if beacon fails, localStorage draft is still there
		}
	}

	/**
	 * Fetch the server-side draft (TenantDO) for cross-device/durable recovery.
	 * Returns null if there's no serverSlug, no draft exists yet (404), or the
	 * request fails — in all cases the local draft remains the fallback.
	 */
	async function fetchServerDraft(): Promise<StoredDraft | null> {
		const slug = currentServerSlug();
		if (!slug) return null;
		try {
			const result = await apiRequest<{
				content: string;
				metadata?: DraftMetadata;
				lastSaved: number;
			}>(`/api/drafts/${encodeURIComponent(slug)}`);
			if (!result) return null;
			return {
				content: result.content,
				savedAt: new Date(result.lastSaved).toISOString(),
				metadata: result.metadata,
			};
		} catch {
			return null;
		}
	}

	function loadDraft(): StoredDraft | null {
		const key = currentDraftKey();
		if (!key) return null;

		try {
			const stored = localStorage.getItem(`draft:${key}`);
			if (stored) {
				return JSON.parse(stored) as StoredDraft;
			}
		} catch (e) {
			console.warn("Failed to load draft:", e);
		}
		return null;
	}

	/** Best-effort server delete so a cleared draft doesn't come back on the next load */
	function deleteServerDraft(): void {
		const slug = currentServerSlug();
		if (!slug) return;
		apiRequest(`/api/drafts/${encodeURIComponent(slug)}`, { method: "DELETE" }).catch(() => {
			// Local draft is already gone; a stale server copy is the fallback
		});
	}

	function clearDraft(): void {
		const key = currentDraftKey();
		if (key) {
			try {
				localStorage.removeItem(`draft:${key}`);
			} catch (e) {
				console.warn("Failed to clear draft:", e);
			}
		}

		hasDraft = false;
		storedDraft = null;
		draftRestorePrompt = false;
		deleteServerDraft();
	}

	function restoreDraft(): void {
		if (storedDraft && setContent) {
			undo = { kind: "restore", content: getContent?.() ?? "" };
			setContent(storedDraft.content);
			lastSavedContent = storedDraft.content;
			if (onDraftRestored) {
				onDraftRestored(storedDraft);
			}
		}
		draftRestorePrompt = false;
	}

	function discardDraft(): void {
		if (storedDraft) {
			undo = {
				kind: "discard",
				content: storedDraft.content,
				savedAt: storedDraft.savedAt,
				metadata: storedDraft.metadata,
			};
		}
		clearDraft();
		if (getContent) {
			lastSavedContent = getContent();
		}
	}

	/** Put things back the way they were before the last restore or discard */
	function undoLast(): void {
		const last = undo;
		if (!last) return;
		undo = null;

		if (last.kind === "restore") {
			setContent?.(last.content);
			lastSavedContent = last.content;
			// The draft is still stored — offer it again
			if (storedDraft) draftRestorePrompt = true;
			return;
		}

		// Undoing a discard: write the draft back and offer it again
		const key = currentDraftKey();
		if (!key) return;
		const draft: StoredDraft = {
			content: last.content,
			savedAt: last.savedAt ?? new Date().toISOString(),
			metadata: last.metadata,
		};
		try {
			localStorage.setItem(`draft:${key}`, JSON.stringify(draft));
		} catch (e) {
			console.warn("Failed to restore draft:", e);
			return;
		}
		storedDraft = draft;
		hasDraft = true;
		draftRestorePrompt = true;
	}

	function clearUndo(): void {
		undo = null;
	}

	function scheduleSave(content: string): void {
		if (!currentDraftKey() || readonly) return;

		// Clear previous timer
		if (draftSaveTimer) {
			clearTimeout(draftSaveTimer);
		}

		// Don't save if content hasn't changed from last saved version
		if (content === lastSavedContent) return;

		// Schedule a draft save
		draftSaveTimer = setTimeout(() => {
			saveDraft();
		}, AUTO_SAVE_DELAY);
	}

	let initialized = false;

	function init(initialContent: string): void {
		// Guard: only run once per component lifecycle.
		// The mount effect can re-run if reactive dependencies sneak in;
		// re-initializing would re-show the draft banner after dismiss.
		if (initialized) return;
		initialized = true;

		// Always set lastSavedContent so auto-save has a correct baseline.
		// Without this, lastSavedContent stays "" when a draft is found,
		// causing the auto-save to think content has changed immediately.
		lastSavedContent = initialContent;

		// Check for existing local draft on mount
		const key = currentDraftKey();
		const local = key ? loadDraft() : null;
		if (local && local.content !== initialContent) {
			storedDraft = local;
			draftRestorePrompt = true;
		}

		// Reconcile against the server copy once it arrives. This is the fix for
		// the case that actually causes data loss: localStorage can be wiped,
		// scoped to a private browsing partition, or just never written (e.g. a
		// tab discard skips beforeunload entirely) while the server copy — synced
		// on every successful autosave — survives. Newest timestamp wins.
		if (currentServerSlug()) {
			fetchServerDraft().then((server) => {
				if (!server) return;
				const localTime = local ? new Date(local.savedAt).getTime() : -Infinity;
				const serverTime = new Date(server.savedAt).getTime();
				if (serverTime > localTime && server.content !== initialContent) {
					storedDraft = server;
					draftRestorePrompt = true;
				}
			});
		}

		// Force-save heartbeat: catches long, uninterrupted typing bursts that
		// never trigger the pause-based debounce above. Re-checks
		// draftRestorePrompt on every tick (not just at setup) since the async
		// server-reconcile above can flip it true after this interval starts.
		if (key && !readonly) {
			forceSaveInterval = setInterval(() => {
				if (draftRestorePrompt || !getContent) return;
				const current = getContent();
				if (current !== lastSavedContent) {
					saveDraft();
				}
			}, FORCE_SAVE_INTERVAL_MS);
		}
	}

	/**
	 * Immediately persist any pending draft save.
	 * Called on component unmount, beforeunload, visibilitychange,
	 * and beforeNavigate to prevent data loss.
	 */
	function flushSave(): void {
		if (!currentDraftKey() || readonly || !getContent) return;

		// If there's a pending debounce timer, cancel it and save now
		if (draftSaveTimer) {
			clearTimeout(draftSaveTimer);
			draftSaveTimer = null;
		}

		// Save if content has changed since last save
		const current = getContent();
		if (current !== lastSavedContent) {
			saveDraft();
		}

		// Best-effort server sync via sendBeacon (survives page teardown)
		beaconSyncToServer();
	}

	function cleanup(): void {
		// Flush any pending draft save before clearing timers
		flushSave();

		if (savedConfirmTimer) {
			clearTimeout(savedConfirmTimer);
		}

		if (forceSaveInterval) {
			clearInterval(forceSaveInterval);
			forceSaveInterval = null;
		}
	}

	function getStatus(): { hasDraft: boolean; storedDraft: StoredDraft | null } {
		return { hasDraft, storedDraft };
	}

	function hasUnsavedChanges(content: string): boolean {
		return content !== lastSavedContent;
	}

	return {
		get hasDraft() {
			return hasDraft;
		},
		get draftRestorePrompt() {
			return draftRestorePrompt;
		},
		get storedDraft() {
			return storedDraft;
		},
		get lastSavedContent() {
			return lastSavedContent;
		},
		get saveStatus() {
			return saveStatus;
		},
		get serverSyncStatus() {
			return serverSyncStatus;
		},
		get undo() {
			return undo;
		},
		init,
		scheduleSave,
		saveDraft,
		clearDraft,
		restoreDraft,
		discardDraft,
		getStatus,
		hasUnsavedChanges,
		flushSave,
		cleanup,
		undoLast,
		clearUndo,
	};
}
