/**
 * The words on a release page (#1927).
 *
 * Two of these cases are releases that were actually thin: a package with no AI
 * summary (every package but the engine) and a tag with no changelog (which is
 * how most tags here were pushed before anyone wrote tag bodies). A release page
 * is the only thing a reader sees, so it has to say something true in both.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSummary, releaseBody } from "./release-body.mjs";

const RELEASE = {
	name: "@autumnsgrove/lattice",
	version: "1.3.0",
	tag: "lattice/v1.3.0",
};

const SUMMARY = {
	version: "v1.3.0",
	summary: "A release that removed what nobody was supposed to import.",
	stats: { totalCommits: 42 },
	scopes: ["curios", "engine"],
	highlights: {
		architecture: ["narrow the engine barrel"],
		features: ["count pull requests on a day"],
		fixes: [],
		refactoring: ["share one GitHub read"],
	},
};

describe("releaseBody with a summary", () => {
	test("leads with the summary and keeps every highlight", () => {
		const body = releaseBody({ ...RELEASE, summary: SUMMARY, changelog: "" });

		assert.match(body, /^A release that removed what nobody was supposed to import\./);
		assert.match(body, /\*\*Architecture & Infrastructure\*\*\n- narrow the engine barrel/);
		assert.match(body, /\*\*Features\*\*\n- count pull requests on a day/);
		assert.match(body, /\*\*Refactoring\*\*\n- share one GitHub read/);
	});

	test("leaves out a section that had nothing in it", () => {
		const body = releaseBody({ ...RELEASE, summary: SUMMARY, changelog: "" });

		assert.doesNotMatch(body, /\*\*Fixes\*\*/);
		assert.doesNotMatch(body, /\*\*Docs\*\*/);
	});

	test("names the areas, the commit count and the package", () => {
		const body = releaseBody({ ...RELEASE, summary: SUMMARY, changelog: "" });

		assert.match(body, /Areas: `curios`, `engine`/);
		assert.match(body, /\*42 total commits\*/);
		assert.match(body, /npmjs\.com\/package\/@autumnsgrove\/lattice\/v\/1\.3\.0/);
	});

	test("prefers the summary over the changelog rather than saying it twice", () => {
		const body = releaseBody({
			...RELEASE,
			summary: SUMMARY,
			changelog: "- a commit message",
		});

		assert.doesNotMatch(body, /### Changes/);
	});
});

describe("releaseBody without a summary", () => {
	test("uses the annotated tag's body as the changelog", () => {
		const body = releaseBody({
			...RELEASE,
			summary: null,
			changelog: "- drop the dead prompt exports\n- bump to 1.3.0",
		});

		assert.match(body, /^## @autumnsgrove\/lattice 1\.3\.0/);
		assert.match(body, /### Changes/);
		assert.match(body, /- drop the dead prompt exports/);
		assert.match(body, /npmjs\.com\/package\/@autumnsgrove\/lattice\/v\/1\.3\.0/);
	});

	test("says why it is thin when the tag carries nothing", () => {
		const body = releaseBody({ ...RELEASE, summary: null, changelog: "" });

		assert.match(body, /Published to npm\./);
		assert.match(body, /The tag \(`lattice\/v1\.3\.0`\) carries no changelog/);
		assert.match(body, /git tag -a/);
	});
});

describe("readSummary", () => {
	test("reads a summary file", () => {
		const dir = mkdtempSync(join(tmpdir(), "release-body-"));
		const path = join(dir, "v1.3.0.json");
		writeFileSync(path, JSON.stringify(SUMMARY));

		assert.equal(readSummary(path)?.summary, SUMMARY.summary);
	});

	test("treats a missing summary as no summary, not as an error", () => {
		assert.equal(readSummary(join(tmpdir(), "nothing-here-at-all.json")), null);
		assert.equal(readSummary(undefined), null);
	});

	test("treats an unreadable summary as no summary, so the changelog still lands", () => {
		const dir = mkdtempSync(join(tmpdir(), "release-body-"));
		const path = join(dir, "broken.json");
		writeFileSync(path, "{ not json");

		assert.equal(readSummary(path), null);
	});
});
