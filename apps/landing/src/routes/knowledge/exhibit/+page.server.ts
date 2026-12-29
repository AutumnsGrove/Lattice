import { exhibitWings } from "#lib/data/knowledge-base.js";
import { scanDocsCategory } from "#lib/server/docs-scanner.js";

export const prerender = true;

export async function load() {
  // exhibitDocs loaded from filesystem scanner (server-only)
  const exhibitDocs = scanDocsCategory("exhibit");

  return {
    exhibits: exhibitDocs,
    exhibitWings,
  };
}
