import { scanAllDocs } from "#lib/server/docs-scanner.js";

export const prerender = true;

export async function load() {
  const { allDocs } = scanAllDocs();
  return { allDocs };
}
