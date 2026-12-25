import { test, expect, type Locator, type Page } from "@playwright/test";

// The row-actions trigger of the register is hidden until the row is hovered
// or the trigger has keyboard focus, and it is always shown on a device that
// cannot hover. A transparent element still counts as visible to Playwright,
// so these tests read the computed opacity and ask the browser which element
// is under the trigger's center.

async function openChecking(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/b/1");
  await page.getByRole("link", { name: "Checking", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "Checking", exact: true })).toBeVisible();
  const row = page
    .getByRole("table", { name: "Transactions" })
    .locator("tbody tr")
    .filter({ has: page.getByRole("button", { name: /^Actions for / }) })
    .first();
  await expect(row).toBeVisible();
  return { row, trigger: row.getByRole("button", { name: /^Actions for / }) };
}

const opacity = (trigger: Locator) => trigger.evaluate((element) => Number(getComputedStyle(element).opacity));

/** True when a click at the trigger's center would reach the trigger. */
const hitsTrigger = (trigger: Locator) =>
  trigger.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return hit !== null && element.contains(hit);
  });

const menu = (page: Page) => page.getByRole("menu", { name: "Transaction actions" });

test.describe("register row actions trigger", () => {
  test("is hidden and not clickable while the row is idle", async ({ page }) => {
    const { trigger } = await openChecking(page);
    await page.mouse.move(0, 0);
    await expect.poll(() => opacity(trigger)).toBe(0);
    expect(await hitsTrigger(trigger)).toBe(false);
  });

  test("shows on row hover, and a click opens the menu", async ({ page }) => {
    const { row, trigger } = await openChecking(page);
    await page.mouse.move(0, 0);
    await row.hover();
    await expect.poll(() => opacity(trigger)).toBe(1);
    expect(await hitsTrigger(trigger)).toBe(true);
    await trigger.click();
    await expect(menu(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
  });

  test("shows on keyboard focus, and Enter opens the menu", async ({ page }) => {
    const { row, trigger } = await openChecking(page);
    await page.mouse.move(0, 0);
    await row.focus();
    // Tab through the row, as a keyboard user does, to the trigger.
    for (let step = 0; step < 15 && !(await trigger.evaluate((element) => element === document.activeElement)); step++) {
      await page.keyboard.press("Tab");
    }
    await expect(trigger).toBeFocused();
    await expect.poll(() => opacity(trigger)).toBe(1);
    await page.keyboard.press("Enter");
    await expect(menu(page)).toBeVisible();
    await expect(menu(page).getByRole("menuitem").first()).toBeFocused();
  });
});

test.describe("register row actions trigger on a device without hover", () => {
  test.use({ hasTouch: true });

  test("is always shown, and a tap opens the menu", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "The hover media feature is emulated through the Chrome DevTools Protocol");
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setEmulatedMedia", {
      features: [{ name: "hover", value: "none" }, { name: "any-hover", value: "none" }],
    });
    const { trigger } = await openChecking(page);
    expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(true);
    await expect.poll(() => opacity(trigger)).toBe(1);
    expect(await hitsTrigger(trigger)).toBe(true);
    await trigger.tap();
    await expect(menu(page)).toBeVisible();
  });
});
