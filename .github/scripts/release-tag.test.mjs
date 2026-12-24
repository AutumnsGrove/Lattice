/**
 * What a release tag means (#1927).
 *
 * The cases are the ones that cost something: a tag whose version does not match
 * the package (a forgotten bump, or a tag at the wrong commit), a tag naming a
 * package that is not published at all, a tag for one of the Go tools, and the
 * pair of names that look alike — `@autumnsgrove/lyra` from npm beside
 * `@autumnsgrove/lyra-lumen` in this repository.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseTag, publishablePackages, resolveRelease } from "./release-tag.mjs";

/** A throwaway workspace root holding only the packages a test needs. */
function workspace(packages) {
	const root = mkdtempSync(join(tmpdir(), "release-tag-"));
	for (const [area, dir, manifest] of packages) {
		mkdirSync(join(root, area, dir), { recursive: true });
		writeFileSync(join(root, area, dir, "package.json"), JSON.stringify(manifest));
	}
	return root;
}

const ENGINE = {
	name: "@autumnsgrove/lattice",
	version: "1.3.0",
	scripts: { test: "vitest run" },
	publishConfig: { access: "public", registry: "https://registry.npmjs.org" },
};

const CURIOS = {
	name: "@autumnsgrove/curios",
	version: "0.2.0",
	publishConfig: { access: "public", registry: "https://registry.npmjs.org" },
};

const THORN = { name: "@autumnsgrove/thorn", version: "0.1.0" };

const lib = (dir, manifest) => ["libs", dir, manifest];

describe("parseTag", () => {
	test("splits a release tag into its package and version", () => {
		assert.deepEqual(parseTag("lattice/v1.3.0"), { short: "lattice", version: "1.3.0" });
		assert.deepEqual(parseTag("curios/v0.2.0-rc.1"), {
			short: "curios",
			version: "0.2.0-rc.1",
		});
	});

	test("refuses a bare version tag, which is the engine's old shape", () => {
		assert.throws(() => parseTag("v1.3.0"), /not a release tag/);
	});

	test("refuses a capitalised package name rather than treating it as an alias", () => {
		assert.throws(() => parseTag("Lattice/v1.3.0"), /lowercase/);
	});

	test("refuses something that is not semver", () => {
		assert.throws(() => parseTag("lattice/v1.3"), /not a release tag/);
	});
});

describe("publishablePackages", () => {
	test("counts a package with a publishConfig and not one without", () => {
		const root = workspace([lib("engine", ENGINE), lib("curios", CURIOS), lib("thorn", THORN)]);

		assert.deepEqual(
			publishablePackages(root).map((pkg) => pkg.short),
			["curios", "lattice"],
		);
	});

	test("maps the package name to its directory, not the other way round", () => {
		const root = workspace([lib("engine", ENGINE)]);

		assert.deepEqual(publishablePackages(root), [
			{
				dir: "libs/engine",
				name: "@autumnsgrove/lattice",
				version: "1.3.0",
				short: "lattice",
			},
		]);
	});
});

describe("resolveRelease", () => {
	test("resolves a tag to its directory, its npm name and its version", () => {
		const root = workspace([lib("engine", ENGINE)]);

		const release = resolveRelease("lattice/v1.3.0", root);

		assert.equal(release.dir, "libs/engine");
		assert.equal(release.name, "@autumnsgrove/lattice");
		assert.equal(release.version, "1.3.0");
	});

	test("labels the engine by version, because that is what the journey page has always read", () => {
		const root = workspace([lib("engine", ENGINE)]);

		assert.equal(resolveRelease("lattice/v1.3.0", root).snapshotLabel, "v1.3.0");
	});

	test("labels every other package by its tag, so two packages cannot collide", () => {
		const root = workspace([lib("curios", CURIOS)]);

		assert.equal(resolveRelease("curios/v0.2.0", root).snapshotLabel, "curios-v0.2.0");
	});

	test("refuses a tag whose version the package is not at, and says what to do", () => {
		const root = workspace([lib("engine", { ...ENGINE, version: "1.2.3" })]);

		assert.throws(
			() => resolveRelease("lattice/v1.3.0", root),
			/is at 1\.2\.3, but the tag says 1\.3\.0.*Bump the version/s,
		);
	});

	test("refuses a package that is workspace-only, and lists the ones that are not", () => {
		const root = workspace([lib("engine", ENGINE), lib("thorn", THORN)]);

		assert.throws(() => resolveRelease("thorn/v0.1.0", root), /no published package is named/);
		assert.throws(() => resolveRelease("thorn/v0.1.0", root), /lattice/);
	});

	test("sends a tool's tag to the workflow that builds binaries", () => {
		const root = workspace([
			lib("engine", ENGINE),
			["tools", "gw", { name: "grove-wrap-go", version: "2.0.0" }],
		]);

		assert.throws(() => resolveRelease("gw/v2.0.0", root), /release-tools\.yml/);
	});

	test("refuses an older tag by default, but resolves it with --any-version", () => {
		const root = workspace([lib("curios", CURIOS)]);

		// curios is at 0.2.0; 0.1.1 was released before that bump.
		assert.throws(() => resolveRelease("curios/v0.1.1", root), /is at 0\.2\.0/);

		const older = resolveRelease("curios/v0.1.1", root, { requireVersion: false });
		assert.equal(older.dir, "libs/curios");
		// The tag names that release, so it is the version to report — the
		// package has moved on since.
		assert.equal(older.version, "0.1.1");
		assert.equal(older.snapshotLabel, "curios-v0.1.1");
	});

	test("does not confuse the repo's lyra-lumen for the published lyra", () => {
		const root = workspace([
			lib("engine", ENGINE),
			lib("lyra", { name: "@autumnsgrove/lyra-lumen", version: "0.1.0" }),
		]);

		// `lyra-lumen` has no publishConfig, and `@autumnsgrove/lyra` lives elsewhere.
		assert.throws(() => resolveRelease("lyra/v0.4.0", root), /no published package is named/);
		assert.deepEqual(
			publishablePackages(root).map((pkg) => pkg.short),
			["lattice"],
		);
	});
});
