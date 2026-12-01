import { expect, test } from "@playwright/test";

test("streams deferred regions out of order into their placeholders", async ({ page }) => {
	await page.goto("/streaming", { waitUntil: "commit" });

	// The shell and fallbacks paint before the slowest region resolves.
	await expect(page.locator("#stream-shell")).toBeVisible();
	await expect(page.locator("#stream-forecast-fallback")).toBeVisible();

	await expect(page.locator("#stream-stats-ready")).toContainText("Visitors: 42");
	await expect(page.locator("#stream-stats-fallback")).toHaveCount(0);
	await expect(page.locator("#stream-outage-error")).toHaveText("Inventory service unavailable");

	// Declarative Shadow DOM inside streamed content still attaches.
	await expect(page.locator("#stream-card li")).toHaveText(["Mon: sun", "Tue: rain", "Wed: wind"]);
	await expect(
		page.locator("#stream-card").evaluate((element) => element.shadowRoot !== null),
	).resolves.toBe(true);

	// Placeholders unwrap and streamed templates and triggers are cleaned up.
	await expect(page.locator("html")).toHaveAttribute("data-elemental", "ready");
	await expect(
		page.locator(
			"elemental-deferred, elemental-deferred-fill, template[data-elemental-deferred-content]",
		),
	).toHaveCount(0);
	await expect(page.locator("#stream-stats > #stream-stats-ready")).toHaveCount(1);

	// Custom elements in streamed content are upgraded by the browser runtime.
	await expect(page.locator("stream-badge")).toHaveAttribute("data-upgraded", "true");
});

test("resolves deferred regions in place during client navigation", async ({ page }) => {
	await page.goto("/about");
	await expect(page.locator("html")).toHaveAttribute("data-elemental", "ready");

	await page.evaluate(() => {
		const link = document.createElement("a");

		link.href = "/streaming";
		link.id = "streaming-link";
		link.textContent = "Streaming";
		document.querySelector(".site-nav")?.append(link);
	});
	await page.locator("#streaming-link").click();

	await expect(page).toHaveURL(/\/streaming$/u);
	await expect(page.locator("#stream-stats-ready")).toContainText("Visitors: 42");
	await expect(page.locator("#stream-outage-error")).toHaveText("Inventory service unavailable");
	await expect(page.locator("#stream-card li")).toHaveCount(3);
	await expect(page.locator("elemental-deferred")).toHaveCount(0);
	await expect(page.locator("#shell-marker")).toBeVisible();
});
