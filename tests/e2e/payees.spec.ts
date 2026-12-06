import { test, expect } from "@playwright/test";

test.describe("payees", () => {
  test("displays payee list", async ({ page }) => {
    await page.goto("/b/1/payees");
    await expect(page.getByRole("heading", { name: "Payees" })).toBeVisible();

    // Seed payees should be visible
    await expect(page.getByText("Whole Foods")).toBeVisible();
    await expect(page.getByText("Acme Corp")).toBeVisible();
  });

  test("filters payees by search", async ({ page }) => {
    await page.goto("/b/1/payees");
    await expect(page.getByRole("heading", { name: "Payees" })).toBeVisible();

    await page.getByLabel("Search payees").fill("Whole");
    await expect(page.getByText("Whole Foods")).toBeVisible();
    await expect(page.getByText("Acme Corp")).not.toBeVisible();

    await page.getByLabel("Search payees").clear();
    await expect(page.getByText("Acme Corp")).toBeVisible();
  });

  test("sorts payees by column", async ({ page }) => {
    await page.goto("/b/1/payees");
    await expect(page.getByRole("heading", { name: "Payees" })).toBeVisible();

    // Click on the Payee column to sort
    await page.getByRole("button", { name: /Payee/ }).click();

    // Verify both payees still visible (we verify it doesn't crash)
    await expect(page.getByText("Whole Foods")).toBeVisible();
    await expect(page.getByText("Acme Corp")).toBeVisible();
  });

  test("navigates to payee detail page", async ({ page }) => {
    await page.goto("/b/1/payees");
    await expect(page.getByRole("heading", { name: "Payees" })).toBeVisible();

    await page.getByRole("link", { name: "Whole Foods" }).click();
    await expect(page).toHaveURL(/\/b\/1\/payees\/\d+/);

    // Payee detail should show payee name as heading
    await expect(page.getByRole("heading", { name: "Whole Foods" })).toBeVisible();
  });

  test("renames from the detail page and keeps the new name after reload", async ({ page }) => {
    const created = await page.request.post("/api/b/1/payees", { data: { name: "Corner Bakery" } });
    expect(created.ok()).toBe(true);
    const { id } = await created.json();
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto("/b/1/payees");
      // The list has no rename control. The rename is on the detail page only.
      await expect(page.getByRole("button", { name: /^Rename/ })).toHaveCount(0);
      await page.getByRole("link", { name: "Corner Bakery" }).click();
      await expect(page).toHaveURL(new RegExp(`/payees/${id}$`));
      await page.getByRole("button", { name: "Rename", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Rename payee" });
      const name = dialog.getByRole("textbox", { name: "Payee name" });
      await expect(name).toBeFocused();
      await name.fill("Corner   Café");
      await name.press("Enter");
      await expect(page.getByRole("heading", { name: "Corner Café" })).toBeVisible();
      await page.getByRole("button", { name: "Rename", exact: true }).click();
      await name.fill("Acme Corp");
      await name.press("Enter");
      await expect(dialog.getByRole("alert")).toContainText("already exists");
      await expect(name).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
      await dialog.getByRole("button", { name: "Save" }).click();
      await expect(dialog.getByRole("alert")).toContainText("already exists");
      await expect(name).toBeFocused();
      await name.fill("CORNER CAFÉ");
      await name.press("Enter");
      await expect(page.getByRole("heading", { name: "CORNER CAFÉ" })).toBeVisible();
      await page.reload();
      await expect(page.getByRole("heading", { name: "CORNER CAFÉ" })).toBeVisible();
      await page.goto("/b/1/payees");
      await expect(page.getByRole("link", { name: "CORNER CAFÉ" })).toBeVisible();
    } finally {
      await page.request.delete(`/api/b/1/payees/${id}`);
    }
  });
});
