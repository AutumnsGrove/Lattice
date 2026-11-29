import { describe, expect, it } from "vitest";
import { getExportReadyEmail } from "./export-ready";

/**
 * The email says "Open your export", so the button has to open a page.
 *
 * It has been three shapes: the Arbor export page (a link to a link), the zip
 * itself (#1884 — which "Download Your Export" promised, but which mail clients
 * with a link preview or overlay refused to fetch), and now the export's own
 * page, which every client can open and which carries the download button.
 */
const email = getExportReadyEmail({
	name: "autumn",
	exportUrl: "https://autumn.grove.place/arbor/export/9f82",
	itemCounts: { posts: 13, pages: 2, images: 69 },
	fileSize: "27.5 MB",
	expiresAt: "2026-12-06",
});

describe("export ready email", () => {
	it("points the button at the export's page", () => {
		expect(email.html).toContain('href="https://autumn.grove.place/arbor/export/9f82"');
	});

	it("never links the zip directly", () => {
		// A direct attachment URL is at the mercy of the mail client's click
		// handling. If this fails, someone has pointed the button back at the file.
		expect(email.html).not.toContain("/api/export/");
		expect(email.text).not.toContain("/api/export/");
	});

	it("says the download happens on the page, rather than promising a file", () => {
		expect(email.html).toContain("Open your export");
		expect(email.html).toContain("download button is on that page");
		expect(email.text).toContain("download button is on that page");
	});

	it("says what is inside and when it expires", () => {
		expect(email.subject).toBe("Your Grove export is ready");
		expect(email.text).toContain("- 69 images");
		expect(email.text).toContain("27.5 MB");
		expect(email.text).toContain("2026-12-06");
	});
});
