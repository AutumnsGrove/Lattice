/**
 * What Wisp says when the fire is lit.
 *
 * Deliberately *not* a model call: opening a session is the one moment nobody has
 * said anything worth answering yet, and spending the writer's key on "hello" is a
 * strange way to begin. Two openings, because the page's state is the only thing
 * that changes what is worth saying first.
 */
export function openingLine(hasDraft: boolean): string {
	return hasDraft
		? "The page already has words in it. Tell me what to add or change, and I'll write it in."
		: "The page is blank. Tell me what you want to say, and I'll put it down with you.";
}
