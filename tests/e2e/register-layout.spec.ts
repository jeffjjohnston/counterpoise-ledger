import { test, expect } from "@playwright/test";

for (const width of [1024, 1440]) {
  for (const [account, column] of [["Checking", "Payee"], ["Brokerage", "Activity"]]) {
    test(`${account} register keeps its flexible column usable at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/b/1");
      await page.getByRole("link", { name: account, exact: true }).first().click();
      const header = page.getByRole("table", { name: "Transactions" }).getByRole("columnheader", { name: column, exact: true });
      await expect(header).toBeVisible();
      // Measure actual browser layout, not the spelling of utility classes.
      const bounds = await header.boundingBox();
      expect(bounds).not.toBeNull();
      expect(bounds!.width).toBeGreaterThanOrEqual(100);
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
      await expect(page.getByRole("table", { name: "Transactions" }).getByRole("columnheader", { name: "Balance", exact: true })).toBeVisible();
    });
  }
}

// Issue report 39: the Simple form's Add button was taller than the fields
// beside it, sat 7px higher, and stretched across three register columns.
for (const width of [1024, 1440]) {
  test(`Simple form's Add button matches the field row at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/b/1");
    await page.getByRole("link", { name: "Checking", exact: true }).first().click();
    await page.getByRole("button", { name: "Simple", exact: true }).click();
    const amount = page.getByRole("textbox", { name: "Amount", exact: true });
    const add = page.getByRole("button", { name: "Add Transaction", exact: true });
    await expect(add).toBeVisible();
    const field = await amount.boundingBox();
    const button = await add.boundingBox();
    expect(field).not.toBeNull();
    expect(button).not.toBeNull();
    expect(Math.abs(button!.y - field!.y)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(button!.height - field!.height)).toBeLessThanOrEqual(0.5);
    expect(button!.width).toBeLessThan(field!.width);
  });
}

// The register sizes itself as the viewport minus the navbar height. When the
// navbar was 1px taller than that height, the document could scroll: a wheel
// over the sidebar moved on to the page when the sidebar reached its end.
for (const width of [390, 844, 1440]) {
  test(`register page fills the viewport without a document scroll at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/b/1");
    await page.getByRole("link", { name: "Checking", exact: true }).first().click();
    await expect(page).toHaveURL(/\/b\/1\/transactions\?accountId=\d+/);
    await expect(page.getByRole("heading", { name: "Checking", exact: true })).toBeVisible();
    const scrollHeight = await page.evaluate(() => document.documentElement.scrollHeight);
    expect(scrollHeight).toBeLessThanOrEqual(800);
    await page.setViewportSize({ width, height: 390 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight)).toBe(390);
  });
}

// The "usually $x–$y" hint of a payee whose amount varies sits directly below
// the empty Amount field, inside its column, and clear of the "Filled from" chip.
for (const width of [1024, 1440]) {
  test(`Simple form's amount range hint sits below the Amount field at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/b/1");
    await page.getByRole("link", { name: "Checking", exact: true }).first().click();
    await page.getByRole("button", { name: "Simple", exact: true }).click();
    await page.getByPlaceholder("Payee", { exact: true }).fill("Whole Foods");
    const amount = page.getByRole("textbox", { name: "Amount", exact: true });
    const hint = page.getByText(/^usually \$/);
    const chip = page.getByRole("button", { name: /^Filled from:/ });
    await expect(hint).toBeVisible();
    await expect(amount).toHaveAccessibleDescription(/^usually \$/);
    const field = (await amount.boundingBox())!;
    const below = (await hint.boundingBox())!;
    const filled = (await chip.boundingBox())!;
    expect(below.y).toBeGreaterThanOrEqual(field.y + field.height);
    expect(below.y - (field.y + field.height)).toBeLessThanOrEqual(8);
    // The hint's box carries padding past the field; its text must not.
    const text = await hint.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const { x, width } = range.getBoundingClientRect();
      return { x, width };
    });
    expect(text.x).toBeGreaterThanOrEqual(field.x - 0.5);
    expect(text.x + text.width).toBeLessThanOrEqual(field.x + field.width + 0.5);
    expect(filled.x + filled.width).toBeLessThanOrEqual(text.x);
  });
}

test("late bank warnings leave the register in place and open from the keyboard", async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/sync/stale-unmatched", async route => {
    await pending;
    await route.fulfill({ json: {
      totalCount: 1,
      accounts: [{ accountId: 1, accountName: "Checking", count: 1, oldestDate: "2026-01-01" }],
      mismatchedLinks: [{ accountId: 1, transactionId: 2, bankAmount: -400, linkedAmount: -500 }],
    } });
  });
  await page.goto("/b/1/transactions");
  const table = page.getByRole("table", { name: "Transactions" });
  await expect(table.locator("tbody tr").first()).toBeVisible();
  const before = await table.boundingBox();
  release();
  const warnings = page.getByText("2 bank warnings");
  await expect(warnings).toBeVisible();
  expect((await table.boundingBox())?.y).toBe(before?.y);
  await warnings.press("Enter");
  await expect(page.getByText(/a different amount from the bank/)).toBeVisible();
  await expect(page.getByText(/older than 9 days/)).toBeVisible();
  await warnings.press("Escape");
  await expect(page.getByText(/a different amount from the bank/)).toBeHidden();
});

test("native modal makes the register inert and guards a platform dismissal", async ({ page }) => {
  await page.goto("/b/1/transactions");
  const table = page.getByRole("table", { name: "Transactions" });
  const opener = table.locator("tbody tr[data-row-id]").first();
  await opener.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Edit Transaction" });
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(el => el.matches(":modal"))).toBe(true);
  await expect(page.locator("html")).toHaveCSS("overflow", "hidden");
  await page.keyboard.press("Tab");
  expect(await dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
  await dialog.getByLabel("Description").fill("Unsaved draft");
  await page.locator("nav a").first().evaluate(el => (el as HTMLElement).focus());
  expect(await dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
  await dialog.evaluate(el => (el as HTMLDialogElement).requestClose());
  await expect(dialog.getByRole("alertdialog")).toBeVisible();
  // A second platform Back without a new activation may force a native
  // close even though the discard prompt has not been answered.
  await dialog.evaluate(el => {
    el.dispatchEvent(new Event("cancel", { cancelable: false }));
    (el as HTMLDialogElement).close();
  });
  await expect(dialog.getByRole("alertdialog")).toBeVisible();
  expect(await dialog.evaluate(el => el.matches(":modal"))).toBe(true);
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(dialog.getByLabel("Description")).toHaveValue("Unsaved draft");
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await expect(page.locator("html")).not.toHaveCSS("overflow", "hidden");
});

test("closing the mobile editor returns keyboard focus to New transaction", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/b/1/transactions");
  const opener = page.getByRole("button", { name: "New transaction" });
  await opener.press("Enter");
  const editor = page.getByRole("dialog", { name: "New Transaction" });
  await expect(editor).toBeVisible();
  await editor.getByRole("button", { name: "Close dialog" }).press("Enter");
  await expect(editor).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test("landscape phone entry fields respect focus zoom and reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 844, height: 390 });
  await page.goto("/b/1/transactions");
  await page.getByRole("button", { name: "New transaction" }).click();
  const dialog = page.getByRole("dialog");
  const field = dialog.getByLabel("Payee", { exact: true });
  await expect(field).toBeVisible();
  await field.focus();
  expect(await field.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  const duration = await dialog.locator(".animate-modal-enter").evaluate(el =>
    parseFloat(getComputedStyle(el).animationDuration));
  expect(duration).toBeLessThan(0.001);
});

test("transaction notes grow with content up to a scrollable limit", async ({ page }) => {
  await page.goto("/b/1/transactions");
  const table = page.getByRole("table", { name: "Transactions" });
  await table.locator("tbody tr[data-row-id]").first().press("Enter");
  const notes = page.getByRole("dialog", { name: "Edit Transaction" }).getByLabel(/^Notes/);
  await notes.fill("");
  const height = () => notes.evaluate(el => el.clientHeight);
  const empty = await height();
  await notes.fill("line\n".repeat(5));
  expect(await height()).toBeGreaterThan(empty);
  await notes.fill("line\n".repeat(20));
  const capped = await height();
  await notes.fill("line\n".repeat(30));
  expect(await height()).toBe(capped);
  expect(await notes.evaluate(el => el.scrollHeight)).toBeGreaterThan(capped);
});

// The row-actions trigger is 28px tall, and a text cell is a 20px line box.
// The trigger must not decide the height of a row: a single-line row is as
// tall with the trigger as without it. The same row is measured twice.
for (const width of [1024, 1440]) {
  test(`the row-actions trigger does not make a register row taller at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/b/1");
    await page.getByRole("link", { name: "Checking", exact: true }).first().click();
    const row = page
      .getByRole("table", { name: "Transactions" })
      .locator("tbody tr")
      .filter({ has: page.getByRole("button", { name: /^Actions for / }) })
      .first();
    await expect(row).toBeVisible();
    // Both heights from one layout pass: the trigger takes no room when it
    // has display: none.
    const [withTrigger, withoutTrigger] = await row.evaluate((element) => {
      const trigger = element.querySelector<HTMLElement>('[aria-label^="Actions for "]')!;
      const before = element.getBoundingClientRect().height;
      trigger.style.display = "none";
      const after = element.getBoundingClientRect().height;
      trigger.style.display = "";
      return [before, after];
    });
    expect(withoutTrigger).toBeGreaterThan(0);
    expect(Math.abs(withTrigger - withoutTrigger)).toBeLessThanOrEqual(0.5);
  });
}
