/**
 * The words on a release page (#1927).
 *
 * Three sources, in order of preference:
 *
 * 1. **The AI summary**, when the release produced one (`snapshots/summaries/<label>.json`).
 *    It is prose about the work, with highlights read from the commits by type.
 * 2. **The annotated tag body**, which is where the changelog lives — the same
 *    place `gw publish` has always put it, and the one thing a tag always carries.
 * 3. **A line saying there was nothing to say.** A release page that explains why
 *    it is thin is more useful than one that is empty, and it is the nudge to
 *    write the next tag's body.
 *
 * Usage:
 *   node .github/scripts/release-body.mjs \
 *     --tag lattice/v1.3.0 --name @autumnsgrove/lattice --version 1.3.0 \
 *     --label v1.3.0 --summary snapshots/summaries/v1.3.0.json --out body.md
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "..", "..");

/** The highlights a summary carries, in the order they read best. */
const SECTIONS = [
	["Architecture & Infrastructure", "architecture"],
	["Features", "features"],
	["Fixes", "fixes"],
	["Refactoring", "refactoring"],
	["Performance", "performance"],
	["Docs", "docs"],
	["Tests", "tests"],
];

/** The annotated tag's body, which is where a changelog goes. */
export function changelogOf(tag, root = REPO_ROOT) {
	try {
		return execFileSync("git", ["tag", "-l", "--format=%(contents:body)", tag], {
			cwd: root,
			encoding: "utf8",
		})
			.split("\n")
			.filter((line) => line.trim() !== "")
			.join("\n")
			.trim();
	} catch {
		return "";
	}
}

function bullets(summary, key) {
	const items = summary?.highlights?.[key];
	if (!Array.isArray(items) || items.length === 0) return "";
	return items
		.filter((item) => typeof item === "string" && item.trim() !== "")
		.map((item) => `- ${item.trim()}`)
		.join("\n");
}

/** The whole body, from whichever sources are available. */
export function releaseBody({ name, version, tag, summary, changelog, npmUrl }) {
	const link = npmUrl ?? `https://www.npmjs.com/package/${name}/v/${version}`;
	const footer = `*${summary?.stats?.totalCommits ?? "—"} total commits* | [npm](${link}) | [journey](https://grove.place/journey)`;

	if (summary !== null && summary !== undefined && typeof summary.summary === "string") {
		const areas = Array.isArray(summary.scopes) ? summary.scopes.slice(0, 8) : [];
		const scopeLine =
			areas.length > 0 ? `Areas: ${areas.map((s) => `\`${s}\``).join(", ")} | ` : "";

		const highlights = SECTIONS.map(([title, key]) => {
			const list = bullets(summary, key);
			return list === "" ? "" : `**${title}**\n${list}`;
		})
			.filter((block) => block !== "")
			.join("\n\n");

		const rest =
			highlights === ""
				? `---\n${scopeLine}${footer}`
				: `### Highlights\n\n${highlights}\n\n---\n${scopeLine}${footer}`;
		return `${summary.summary.trim()}\n\n${rest}`;
	}

	if (changelog !== undefined && changelog !== null && changelog.trim() !== "") {
		return `## ${name} ${version}\n\n### Changes\n\n${changelog.trim()}\n\n---\n[npm](${link})`;
	}

	return (
		`## ${name} ${version}\n\n` +
		`Published to npm. The tag (\`${tag}\`) carries no changelog — write one into the ` +
		`annotated tag's body (\`git tag -a … -m\`) and it lands here instead of this line.\n\n` +
		`---\n[npm](${link})`
	);
}

/** Read a summary file, or nothing at all when there is not one. */
export function readSummary(path) {
	if (path === undefined || path === null || !existsSync(path)) return null;
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		// A summary that cannot be read is a missing paragraph, never a failed
		// release. The changelog fallback is right there.
		return null;
	}
}

function args(argv) {
	const found = {};
	for (let index = 0; index < argv.length; index++) {
		const key = argv[index];
		if (!key.startsWith("--")) continue;
		found[key.slice(2)] = argv[index + 1];
		index++;
	}
	return found;
}

function main(argv) {
	const flags = args(argv);
	const name = flags.name;
	const version = flags.version;
	const tag = flags.tag;

	if (!name || !version || !tag) {
		console.error(
			"usage: release-body.mjs --tag <tag> --name <npm name> --version <version> [--summary <file>] [--out <file>]",
		);
		return 2;
	}

	const body = releaseBody({
		name,
		version,
		tag,
		summary: readSummary(flags.summary),
		changelog: changelogOf(tag),
		npmUrl: flags["npm-url"],
	});

	if (flags.out) writeFileSync(flags.out, `${body}\n`);
	else console.log(body);

	return 0;
}

const invokedDirectly =
	process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
	process.exit(main(process.argv.slice(2)));
}
