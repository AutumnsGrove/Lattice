/**
 * What a `completeExport` that changed no rows actually means.
 *
 * The two interesting cases look identical from the return value and need
 * opposite treatment: a step that ran twice after its own write must keep the
 * archive, and a cancel that won the race must not. Kept in its own module so it
 * can be tested without dragging a Worker runtime into the test.
 */
export type CompletionMiss = "already-complete" | "cancelled" | "closed";

export function classifyCompletionMiss(
	row: { status: string; r2_key: string | null } | null,
	r2Key: string,
): CompletionMiss {
	if (row?.status === "complete" && row.r2_key === r2Key) return "already-complete";
	if (row?.status === "cancelled") return "cancelled";
	return "closed";
}
