import { test, expect } from "@playwright/test";

test.describe("investment account navigation - no flickering", () => {
  test("positions section DOM node is preserved when switching between investment accounts", async ({
    page,
  }) => {
    await page.goto("/b/1/transactions");

    // Navigate to first investment account and wait for positions to load
    await page.getByRole("link", { name: "Brokerage" }).click();
    await expect(
      page.getByTestId("investment-positions-section")
    ).toBeVisible({ timeout: 10000 });
    await expect(
      page.getByTestId("investment-positions-loading")
    ).not.toBeVisible({ timeout: 10000 });

    // Capture a direct reference to the DOM node
    const sectionHandle = await page
      .getByTestId("investment-positions-section")
      .elementHandle();

    // Navigate to second investment account
    await page.getByRole("link", { name: "Retirement" }).click();
    await expect(
      page.getByRole("heading", { name: "Retirement" })
    ).toBeVisible();

    // The DOM node must still be attached — if the scroll container was remounted
    // due to a key change, this element would be detached from the document
    const isStillInDocument = await sectionHandle!.evaluate((el) =>
      document.contains(el)
    );
    expect(isStillInDocument).toBe(true);
  });

  test("reserves space without showing the previous account’s holdings", async ({
    page,
  }) => {
    await page.goto("/b/1/transactions");

    // Navigate to first investment account and wait for positions to fully load
    await page.getByRole("link", { name: "Brokerage" }).click();
    await expect(
      page.getByTestId("investment-positions-section")
    ).toBeVisible({ timeout: 10000 });
    await expect(
      page.getByTestId("investment-positions-loading")
    ).not.toBeVisible({ timeout: 10000 });

    const section = page.getByTestId("investment-positions-section");
    await expect(section.getByText("Vanguard Total Stock Market")).toBeVisible();
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route("**/investments/positions**", async route => {
      await pending;
      await route.continue();
    });
    const requested = page.waitForRequest("**/investments/positions**");
    await page.getByRole("link", { name: "Retirement" }).click();
    await requested;
    const skeleton = page.getByTestId("investment-positions-loading");
    await expect(skeleton).toBeVisible();
    await expect(section.getByText("Vanguard Total Stock Market")).toHaveCount(0);
    release();
    await expect(skeleton).toBeHidden();
  });
});
