/**
 * Which package is a release tag for? (#1927)
 *
 * A release is a tag `<package>/v<version>` pushed at `main`, and the tag has to
 * agree with the package it names — a publish that disagrees with its tag is
 * worse than a failed release, because the registry keeps it. This is the one
 * place that decides what a tag means:
 *
 *   lattice/v1.3.0   → libs/engine        @autumnsgrove/lattice 1.3.0
 *   curios/v0.2.0    → libs/curios        @autumnsgrove/curios  0.2.0
 *   gw/v2.0.0        → tools/grove-wrap-go  (not an npm package; release-tools.yml)
 *
 * It reads the workspace rather than a hand-kept table, for the same reason
 * `affected-packages.mjs` does: a package added tomorrow is releasable the day it
 * appears, and the two cannot drift.
 *
 * Usage:
 *   node .github/scripts/release-tag.mjs --tag lattice/v1.3.0
 *   node .github/scripts/release-tag.mjs --tag lattice/v1.3.0 --github-output
 *   node .github/scripts/release-tag.mjs --list
 *
 * Exit status is 1 with a message that says what to do, not just what is wrong.
 */

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { discoverPackages } from "./affected-packages.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..", "..");

/**
 * `<name>/v<semver>`. The name is the part of the npm package after the scope,
 * lowercased, because a tag is typed by hand and `Lattice/v1.3.0` should not be
 * a different tag from `lattice/v1.3.0` — rather, it should be refused.
 */
const TAG_SHAPE = /^([a-z][a-z0-9-]*)\/v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

/** A tag this script understands, as its two parts. */
export function parseTag(tag) {
	const match = TAG_SHAPE.exec(tag);
	if (match === null) {
		throw new Error(
			`"${tag}" is not a release tag. A release is <package>/v<version>, ` +
				`such as lattice/v1.3.0 — the package name is lowercase and the ` +
				`version is semver. Tags for the gw binaries (gw/v2.0.0) belong to release-tools.yml.`,
		);
	}
	return { short: match[1], version: match[2] };
}

/** Every workspace package that is meant to reach npm. */
export function publishablePackages(root = REPO_ROOT) {
	const found = [];
	for (const pkg of discoverPackages(root).values()) {
		const manifest = readManifest(root, pkg.dir);
		if (!isPublishable(manifest)) continue;
		found.push({
			dir: pkg.dir,
			name: manifest.name,
			version: manifest.version,
			short: manifest.name.replace(/^@[^/]+\//, ""),
		});
	}
	return found.sort((left, right) => (left.dir < right.dir ? -1 : 1));
}

/**
 * What a tag means, or a message saying what to do about it.
 *
 * The version check is the important one and it runs before anything is built.
 * A tag that names a version the package is not at is either a forgotten bump or
 * a tag pushed at the wrong commit; either way there is nothing to publish.
 */
export function resolveRelease(tag, root = REPO_ROOT, options = {}) {
	const parsed = parseTag(tag);
	const packages = publishablePackages(root);
	const pkg = packages.find((candidate) => candidate.short === parsed.short);

	if (pkg === undefined) {
		// A tool is released by its own workflow, not this one. Saying so is
		// cheaper than a reader working out why `gw/v2.0.0` is refused.
		if (existsSync(join(root, "tools", parsed.short))) {
			throw new Error(
				`"${parsed.short}" is a tool, not an npm package. Binaries are released ` +
					`by release-tools.yml — push the tag and that workflow builds it.`,
			);
		}
		const known = packages.map((candidate) => candidate.short).join(", ");
		throw new Error(
			`no published package is named "${parsed.short}". The packages that reach ` +
				`npm are: ${known}. A package without a publishConfig is workspace-only ` +
				`and is not released this way.`,
		);
	}

	// A release reads the version as a promise the publish keeps. Regenerating a
	// summary for an older release is the one job that must work when the tag and
	// the tree have diverged — the version it names is in the past on purpose.
	if (options.requireVersion !== false && pkg.version !== parsed.version) {
		throw new Error(
			`${pkg.dir} is at ${pkg.version}, but the tag says ${parsed.version}. ` +
				`Bump the version in a pull request, merge it, and tag the merge commit — ` +
				`a publish that disagrees with its tag cannot be taken back.`,
		);
	}

	return {
		tag,
		dir: pkg.dir,
		name: pkg.name,
		// The tag names the release. When the version check ran this is the same
		// number; with `--any-version` it is the only honest answer, because the
		// package moved on after that release.
		version: parsed.version,
		// The engine's history is the one `snapshots/history.csv` and the journey
		// page have kept since v0.9.x, labelled by version alone. Every other
		// package is new to the page, so it keeps its tag as the label.
		snapshotLabel: pkg.name === "@autumnsgrove/lattice" ? `v${pkg.version}` : tag.replace("/", "-"),
	};
}

/**
 * Whether a package is for other people or only for this repository.
 *
 * `publishConfig` is the flag, and it is the only one: `private: true` would stop
 * pnpm installing it as a workspace dependency, which is not what workspace-only
 * means here. A package with no `publishConfig` is simply never published.
 */
function isPublishable(manifest) {
	return manifest.publishConfig !== undefined && manifest.publishConfig !== null;
}

function readManifest(root, dir) {
	try {
		return JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"));
	} catch {
		return {};
	}
}

/** `--tag <tag>` and `--list`, or a message saying how to use it. */
function main(argv) {
	const root = REPO_ROOT;
	const list = argv.includes("--list");

	if (list) {
		for (const pkg of publishablePackages(root)) {
			console.log(`${pkg.dir}\t${pkg.name}\t${pkg.version}\t${pkg.short}/v${pkg.version}`);
		}
		return 0;
	}

	const index = argv.indexOf("--tag");
	const tag = index === -1 ? undefined : argv[index + 1];
	if (tag === undefined) {
		console.error("usage: release-tag.mjs --tag <package>/v<version> [--any-version] | --list");
		return 2;
	}

	const release = resolveRelease(tag, root, {
		// `--any-version` is for regenerating something that was already released:
		// an older summary is measured against an older version by definition.
		requireVersion: !argv.includes("--any-version"),
	});
	console.log(`${release.name} ${release.version} from ${release.dir}`);

	if (argv.includes("--github-output")) {
		const output = process.env.GITHUB_OUTPUT;
		if (!output) {
			console.error("--github-output needs $GITHUB_OUTPUT");
			return 2;
		}
		const lines = [
			`tag=${release.tag}`,
			`dir=${release.dir}`,
			`name=${release.name}`,
			`version=${release.version}`,
			`snapshot_label=${release.snapshotLabel}`,
		];
		appendFileSync(output, `${lines.join("\n")}\n`);
	}

	return 0;
}

const invokedDirectly =
	process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
	try {
		process.exit(main(process.argv.slice(2)));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}
