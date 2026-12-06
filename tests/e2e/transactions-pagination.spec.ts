import { buildSeedData } from "./seed-data";
import { test, expect } from "./fixtures";

test("paginates transactions for a selected account", async ({ page, bookId }) => {
  await page.goto(`/b/${bookId}/transactions`);

  await page.getByRole("link", { name: "Checking" }).first().click();
  await expect(page.getByRole("table", { name: "Transactions" }).getByRole("columnheader", { name: "Balance" })).toBeVisible();

  // The year attribute selects the transaction rows only, not the year dividers.
  const rows = page.getByRole("table", { name: "Transactions" }).locator("tbody tr[data-effective-year]");
  await expect(rows).toHaveCount(50);

  // Scroll to bottom to trigger infinite scroll loading
  const scrollForMore = page.getByText("Scroll for more");
  await expect(scrollForMore).toBeVisible();
  await scrollForMore.scrollIntoViewIfNeeded();

  await expect(rows).toHaveCount(buildSeedData().checkingTransactionCount);
  await expect(scrollForMore).not.toBeVisible();
});

test("comes back to the same rows and scroll position after Back", async ({ page, bookId }) => {
  await page.goto(`/b/${bookId}/transactions`);
  await page.getByRole("link", { name: "Checking" }).first().click();
  const rows = page.getByRole("table", { name: "Transactions" }).locator("tbody tr[data-effective-year]");
  await expect(rows).toHaveCount(50);

  // Load the second page, then scroll part of the way back up.
  await page.getByText("Scroll for more").scrollIntoViewIfNeeded();
  const total = buildSeedData().checkingTransactionCount;
  await expect(rows).toHaveCount(total);
  const register = page.locator("main .overflow-y-auto.bg-surface");
  await register.evaluate((element) => { element.scrollTop = 600; });
  await expect.poll(() => register.evaluate((element) => element.scrollTop)).toBe(600);

  // Leave for another page, then come back.
  await page.goto(`/b/${bookId}/payees`);
  await page.goBack();
  await expect(rows).toHaveCount(total);
  await expect.poll(() => register.evaluate((element) => element.scrollTop)).toBe(600);
});
