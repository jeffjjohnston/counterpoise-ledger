import { test, expect } from "@playwright/test";

// Each row of the account list keeps an icon-wide box before the name: an
// emoji, a drawing of an asset or liability account's kind, or nothing. The
// names of the top-level accounts then start in one column, whichever of the
// three a row has.
for (const width of [390, 1440]) {
  test(`account list names start in one column at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/b/1");
    await page.getByRole("link", { name: "Checking", exact: true }).first().click();
    await expect(page.getByRole("heading", { name: "Checking", exact: true })).toBeVisible();
    if (width < 1024) {
      await page.getByRole("button", { name: "New transaction", exact: true }).click();
    } else {
      await page.getByRole("button", { name: "Simple", exact: true }).click();
    }
    const to = page.getByRole("combobox", { name: "To Account", exact: true }).last();
    await to.click();
    const listbox = page.getByRole("listbox", { name: "To Account options" });
    await expect(listbox.getByRole("option", { name: /Savings/ })).toBeVisible();

    // Measure where each name's text starts, not the classes that put it there.
    const starts = await listbox.evaluate((list) =>
      [...list.querySelectorAll('[role="option"]')].flatMap((option) => {
        const walker = document.createTreeWalker(option, NodeFilter.SHOW_TEXT, {
          acceptNode: (node) =>
            node.textContent?.trim() && !node.parentElement?.closest('[aria-hidden="true"]')
              ? NodeFilter.FILTER_ACCEPT
              : NodeFilter.FILTER_SKIP,
        });
        const text = walker.nextNode();
        if (!text) return [];
        const range = document.createRange();
        range.selectNodeContents(text);
        const isChild = !!option.textContent?.includes("↓");
        return isChild ? [] : [{ name: text.textContent!.trim(), left: range.getBoundingClientRect().left }];
      })
    );

    const names = starts.map((s) => s.name);
    // A drawn asset account and an account with no mark at all are both here.
    expect(names).toEqual(expect.arrayContaining(["Savings", "Salary"]));
    const lefts = starts.map((s) => s.left);
    expect(Math.max(...lefts) - Math.min(...lefts)).toBeLessThanOrEqual(1);
  });
}

// The register's Simple row gives the two account fields all the width left
// after Date, Payee, Amount and Add, so a long account name is not cut to a
// few letters while an empty gap sits before the Add button.
for (const width of [1024, 1440]) {
  test(`Simple row's account fields reach the Amount field at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/b/1");
    await page.getByRole("link", { name: "Checking", exact: true }).first().click();
    await page.getByRole("button", { name: "Simple", exact: true }).click();
    const from = await page.getByRole("combobox", { name: "From Account", exact: true }).first().boundingBox();
    const to = await page.getByRole("combobox", { name: "To Account", exact: true }).first().boundingBox();
    const amount = await page.getByRole("textbox", { name: "Amount", exact: true }).boundingBox();
    const add = await page.getByRole("button", { name: "Add Transaction", exact: true }).boundingBox();
    expect(from && to && amount && add).toBeTruthy();
    // Only the field padding separates To from Amount, and Amount from Add.
    expect(amount!.x - (to!.x + to!.width)).toBeLessThanOrEqual(16);
    expect(add!.x - (amount!.x + amount!.width)).toBeLessThanOrEqual(16);
    // The two account fields share their track evenly.
    expect(Math.abs(from!.width - to!.width)).toBeLessThanOrEqual(1);
    expect(from!.width).toBeGreaterThanOrEqual(width >= 1440 ? 200 : 100);
  });
}
