import { describe, expect, it } from "vitest";
import { getExportReadyEmail } from "./export-ready";

/**
 * The email says "Download Your Export", so the button has to download it.
 *
 * It used to point at the Arbor export page, which is a link to a page with a
 * link on it — accurate, but not what the button promised, and the footnote
 * apologised for it ("This link leads to your account"). The direct link is the
 * promise; the page is the fallback for a browser with no session.
 */
const email = getExportReadyEmail({
	name: "autumn",
	downloadUrl: "https://autumn.grove.place/api/export/9f82/download",
	exportPageUrl: "https://autumn.grove.place/arbor/export",
	itemCounts: { posts: 13, pages: 2, images: 69 },
	fileSize: "27.5 MB",
	expiresAt: "2026-12-06",
});

describe("export ready email", () => {
	it("points the button at the zip", () => {
		expect(email.html).toContain('href="https://autumn.grove.place/api/export/9f82/download"');
	});

	it("keeps the export page as a way back in", () => {
		expect(email.html).toContain('href="https://autumn.grove.place/arbor/export"');
		expect(email.text).toContain("https://autumn.grove.place/arbor/export");
	});

	it("does not claim the link goes to the account", () => {
		expect(email.html).not.toContain("leads to your account");
	});

	it("says what is inside and when it expires", () => {
		expect(email.subject).toBe("Your Grove export is ready");
		expect(email.text).toContain("- 69 images");
		expect(email.text).toContain("27.5 MB");
		expect(email.text).toContain("2026-12-06");
	});
});
