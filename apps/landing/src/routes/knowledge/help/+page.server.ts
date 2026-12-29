import { scanDocsCategory } from "#lib/server/docs-scanner.js";
import { helpSections } from "#lib/data/category-metadata.js";

export const prerender = true;

export async function load() {
  const helpArticles = scanDocsCategory("help");
  return {
    helpArticles,
    helpSections,
  };
}
