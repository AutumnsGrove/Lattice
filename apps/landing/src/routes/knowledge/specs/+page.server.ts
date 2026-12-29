import { scanDocsCategory } from "#lib/server/docs-scanner.js";
import { specCategories } from "#lib/data/category-metadata.js";

export const prerender = true;

export async function load() {
  const specs = scanDocsCategory("specs");
  return {
    specs,
    specCategories,
  };
}
