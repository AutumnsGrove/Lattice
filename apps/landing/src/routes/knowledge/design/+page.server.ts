import { scanDocsCategory } from "#lib/server/docs-scanner.js";

export const prerender = true;

export async function load() {
  const designDocs = scanDocsCategory("design");
  return {
    designDocs,
  };
}
