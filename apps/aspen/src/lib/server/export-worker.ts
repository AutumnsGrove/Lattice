/**
 * Reading a response from the grove-export worker
 *
 * The three export routes all proxy to the same worker over a service binding.
 * Normally it answers JSON in every case, including its own errors — but a
 * platform failure (a 5xx from the runtime, a binding that isn't deployed yet)
 * arrives as HTML, and `response.json()` would throw that back at the Wanderer
 * as an unhandled exception instead of a sentence.
 *
 * One reader, so no route has to remember that.
 */
export async function readWorkerJson<T>(response: Response): Promise<T | null> {
	try {
		return (await response.json()) as T;
	} catch {
		// Not JSON. The caller decides what to say; it still has `response.ok`
		// and `response.status`, which are the parts it can act on.
		return null;
	}
}
