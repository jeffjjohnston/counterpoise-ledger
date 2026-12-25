import { test, expect, type Locator, type Page } from "@playwright/test";

// Forced colors mode (Windows High Contrast) removes each box-shadow, and the
// focus rings of the app are box-shadows. A control keeps a visible focus
// indicator there only through its outline (guides/components-and-ui.md).
// These tests reach each control with the keyboard, as a user does, and
// compare the pixels around it with and without the focus.

async function tabTo(page: Page, control: Locator) {
  for (let step = 0; step < 30; step++) {
    if (await control.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(control).toBeFocused();
}

/** The pixels of the control and a margin around it, where a ring is drawn. */
async function around(page: Page, control: Locator) {
  const box = (await control.boundingBox())!;
  const margin = 8;
  return page.screenshot({
    clip: { x: box.x - margin, y: box.y - margin, width: box.width + 2 * margin, height: box.height + 2 * margin },
    animations: "disabled",
  });
}

async function expectVisibleFocus(page: Page, control: Locator) {
  await tabTo(page, control);
  const focused = await around(page, control);
  await control.evaluate((element) => (element as HTMLElement).blur());
  const blurred = await around(page, control);
  expect(focused.equals(blurred), "the focus changes no pixel around the control").toBe(false);
}

test.describe("keyboard focus in forced colors mode", () => {
  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ forcedColors: "active" });
    await page.setViewportSize({ width: 1440, height: 900 });
  });

  test.describe("signed out", () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    test("the login fields and the button show the focus", async ({ page }) => {
      await page.goto("/login");
      expect(await page.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(true);
      await page.mouse.move(0, 0);
      await expectVisibleFocus(page, page.getByLabel("Username"));
      await expectVisibleFocus(page, page.getByLabel("Password", { exact: true }));
      await expectVisibleFocus(page, page.getByRole("button", { name: "Sign in" }));
    });
  });

  test("a navbar link and a link in a list show the focus", async ({ page }) => {
    await page.goto("/b/1");
    await page.mouse.move(0, 0);
    const nav = page.getByRole("navigation", { name: "Primary" });
    await expectVisibleFocus(page, nav.getByRole("link", { name: "Securities", exact: true }));
    await nav.getByRole("link", { name: "Recurring", exact: true }).click();
    await page.mouse.move(0, 0);
    await expectVisibleFocus(page, page.getByRole("link", { name: "Monthly Rent" }).first());
  });
});
