import { test, expect, type Page } from "@playwright/test";
import { buildSeedData } from "./seed-data";

/**
 * The filter controls are not in the header. They sit behind a Filters button
 * in a popover (components/transactions/TransactionFilters.tsx), with each
 * active filter shown back as a removable chip. Every test here therefore
 * opens the popover before touching a control, and closes it afterwards so
 * the assertions run against the page a user would actually be looking at.
 */
async function openFilters(page: Page) {
  await page.getByRole("button", { name: "Filters" }).click();
  const panel = page.getByRole("dialog", { name: "Transaction filters" });
  await expect(panel).toBeVisible();
  return panel;
}

/**
 * Toggles the popover shut with its own button rather than Escape. The
 * component closes on a document-level Escape, but so do the register's other
 * overlays, so driving the button keeps this test independent of which one
 * would win.
 */
async function closeFilters(page: Page) {
  await page.getByRole("button", { name: "Filters" }).click();
  await expect(
    page.getByRole("dialog", { name: "Transaction filters" })
  ).toBeHidden();
}

test.describe("transaction filtering", () => {
  test("filters transactions by date range", async ({ page }) => {
    const seed = buildSeedData();

    await page.goto("/b/1/transactions");
    await expect(page.getByRole("heading", { name: "All Transactions" })).toBeVisible();
    await expect(page.getByRole("table", { name: "Transactions" }).locator("tbody tr").first()).toBeVisible();

    // Verify all transactions are present (transfers + a few named ones)
    const initialCount = await page.getByRole("table", { name: "Transactions" }).locator("tbody tr").count();
    expect(initialCount).toBeGreaterThan(10);

    // Set date range to last year only. Both fields are native date inputs, so
    // they take the seed's YYYY-MM-DD strings directly.
    const filters = await openFilters(page);
    await filters.getByLabel("From", { exact: true }).fill(seed.dates.lastYearStart);
    await filters.getByLabel("To", { exact: true }).fill(seed.dates.lastYearEnd);
    await closeFilters(page);

    // The active range is reported back as a chip once the popover is shut.
    await expect(page.getByRole("button", { name: /^Clear .+ filter$/ }).first()).toBeVisible();

    // Wait for filtered results — only last-year transactions should remain
    // Last year has 3 transactions: Salary (Acme Corp), Groceries (Whole Foods), Buy VTI
    await expect(async () => {
      const count = await page.getByRole("table", { name: "Transactions" }).locator("tbody tr").count();
      expect(count).toBeLessThan(10);
    }).toPass({ timeout: 10000 });

    // Verify last-year transactions are visible (by payee or account names)
    await expect(page.getByText("Acme Corp").first()).toBeVisible();
    await expect(page.getByText("Whole Foods").first()).toBeVisible();

    // Current month and last month transfers should not be visible
    // Check that current-month date string is absent from table rows
    const currentMonthFormatted = new Date(seed.dates.currentMonth).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    await expect(page.getByRole("table", { name: "Transactions" }).locator("tbody").getByText(currentMonthFormatted)).not.toBeVisible();

    // The range is in the URL, so a reload keeps it.
    await expect(page).toHaveURL(new RegExp(`startDate=${seed.dates.lastYearStart}.*endDate=${seed.dates.lastYearEnd}`));
    await page.reload();
    await expect(page.getByRole("button", { name: /^Clear .+ filter$/ }).first()).toBeVisible();
    await expect(async () => {
      const count = await page.getByRole("table", { name: "Transactions" }).locator("tbody tr").count();
      expect(count).toBeLessThan(10);
    }).toPass({ timeout: 10000 });
  });

  test("filters transactions by payee", async ({ page }) => {
    await page.goto("/b/1/transactions");
    await expect(page.getByRole("heading", { name: "All Transactions" })).toBeVisible();
    await expect(page.getByRole("table", { name: "Transactions" }).locator("tbody tr").first()).toBeVisible();

    // Use the payee filter
    const filters = await openFilters(page);
    const payeeFilter = filters.getByPlaceholder("Any payee");
    await payeeFilter.click();
    await payeeFilter.fill("Whole Foods");

    // Select from dropdown
    await filters.getByRole("option", { name: "Whole Foods", exact: true }).click();
    await closeFilters(page);

    // Wait for filtered results — only Whole Foods transactions visible
    await expect(async () => {
      const count = await page.getByRole("table", { name: "Transactions" }).locator("tbody tr").count();
      expect(count).toBeGreaterThan(0);
      expect(count).toBeLessThan(10);
    }).toPass({ timeout: 10000 });

    // Whole Foods rows should appear
    await expect(page.getByRole("table", { name: "Transactions" }).locator("tbody tr").filter({ hasText: "Whole Foods" }).first()).toBeVisible();

    // Acme Corp (salary) rows should not appear
    await expect(page.getByRole("table", { name: "Transactions" }).locator("tbody tr").filter({ hasText: "Acme Corp" })).toHaveCount(0);
  });

  test("clears date filter restores all transactions", async ({ page }) => {
    const seed = buildSeedData();

    await page.goto("/b/1/transactions");
    await expect(page.getByRole("heading", { name: "All Transactions" })).toBeVisible();
    await expect(page.getByRole("table", { name: "Transactions" }).locator("tbody tr").first()).toBeVisible();

    // Apply a restrictive date range (only last year)
    let filters = await openFilters(page);
    await filters.getByLabel("From", { exact: true }).fill(seed.dates.lastYearStart);
    await filters.getByLabel("To", { exact: true }).fill(seed.dates.lastYearEnd);
    await closeFilters(page);

    // Wait for filter to apply — should have fewer rows
    await expect(async () => {
      const count = await page.getByRole("table", { name: "Transactions" }).locator("tbody tr").count();
      expect(count).toBeLessThan(10);
    }).toPass({ timeout: 10000 });

    // Clear the date range using the popover's Clear dates button. The header
    // chip's own remove button clears the same state, but its accessible name
    // embeds the formatted range, and the mobile chip carries a near-identical
    // one — this button names itself the same way whatever the range is.
    filters = await openFilters(page);
    await filters.getByRole("button", { name: "Clear dates" }).click();
    await closeFilters(page);

    // All transactions should reappear (transfers + named ones)
    await expect(async () => {
      const count = await page.getByRole("table", { name: "Transactions" }).locator("tbody tr").count();
      expect(count).toBeGreaterThan(10);
    }).toPass({ timeout: 10000 });
  });
});
