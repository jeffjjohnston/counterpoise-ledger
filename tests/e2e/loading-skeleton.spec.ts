import { test, expect } from "@playwright/test";

// A loading placeholder (components/ui/LoadingRegion.tsx, Skeleton.tsx) must
// say what loads to a screen reader, and stay visible in forced colors mode,
// which drops each background color. Without the forced colors rule in
// app/globals.css the placeholder disappears and the page looks empty.
// The register request is held, so the placeholder stays on the screen.

test("the register placeholder is announced and visible in forced colors mode", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/api\/b\/\d+\/transactions\?/, async (route) => {
    await held;
    await route.continue().catch(() => {});
  });

  await page.goto("/b/1/transactions");
  await expect(page.getByRole("status").filter({ hasText: "Loading transactions" })).toBeAttached();
  const region = page.locator('[aria-busy="true"]').filter({ has: page.locator(".skeleton") }).first();
  await expect(region).toHaveAttribute("aria-hidden", "true");

  // Forced colors paints a background in Canvas, the color of the page, so a
  // placeholder without the rule is still painted, only in the page's color.
  const { fill, canvas } = await region
    .locator(".skeleton")
    .first()
    .evaluate((element) => {
      const probe = document.createElement("div");
      probe.style.backgroundColor = "Canvas";
      document.body.append(probe);
      const canvas = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return { fill: getComputedStyle(element).backgroundColor, canvas };
    });
  expect(fill, "the placeholder stands out from the page in forced colors mode").not.toBe(canvas);

  release();
  await expect(page.locator("tr[data-row-id]").first()).toBeVisible();
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
});
