import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { rows } from "../helpers/sql";

// Each route must have its own document title (WCAG 2.4.2). A page that does
// not set one keeps the title of the page before it, so a screen reader
// announces no page change. These tests read document.title in the browser.

const root = join(import.meta.dirname, "..", "..");

/** Every page module under app/, as the router imports them. */
function pageFiles(dir: string): string[] {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return pageFiles(path);
    return entry.name === "page.tsx" ? [path] : [];
  });
}

type Ids = { book: number; bookName: string; payee: number; rule: number; security: number; checking: number };

/**
 * The URL and the expected page name of each page file. A page in a book has
 * the book name after its own name. A new page file without a row here fails
 * the inventory test below.
 */
const PAGES: Record<string, (ids: Ids) => { url: string; name: string; inBook?: boolean }> = {
  "app/page.tsx": () => ({ url: "/", name: "Your Books" }),
  "app/login/page.tsx": () => ({ url: "/login", name: "Sign in" }),
  "app/register/page.tsx": () => ({ url: "/register", name: "Create account" }),
  "app/settings/page.tsx": () => ({ url: "/settings", name: "Settings" }),
  "app/oauth/consent/page.tsx": () => ({ url: "/oauth/consent", name: "Authorize access" }),
  "app/b/[bookId]/page.tsx": ({ book }) => ({ url: `/b/${book}`, name: "Dashboard", inBook: true }),
  "app/b/[bookId]/accounts/page.tsx": ({ book }) => ({ url: `/b/${book}/accounts`, name: "Chart of Accounts", inBook: true }),
  "app/b/[bookId]/payees/page.tsx": ({ book }) => ({ url: `/b/${book}/payees`, name: "Payees", inBook: true }),
  "app/b/[bookId]/payees/[id]/page.tsx": ({ book, payee }) => ({ url: `/b/${book}/payees/${payee}`, name: "Whole Foods", inBook: true }),
  "app/b/[bookId]/recurring/page.tsx": ({ book }) => ({ url: `/b/${book}/recurring`, name: "Recurring Transactions", inBook: true }),
  "app/b/[bookId]/recurring/[id]/page.tsx": ({ book, rule }) => ({ url: `/b/${book}/recurring/${rule}`, name: "Monthly Rent", inBook: true }),
  "app/b/[bookId]/reports/page.tsx": ({ book }) => ({ url: `/b/${book}/reports`, name: "Reports", inBook: true }),
  "app/b/[bookId]/reports/income-statement/page.tsx": ({ book }) => ({ url: `/b/${book}/reports/income-statement`, name: "Income Statement", inBook: true }),
  "app/b/[bookId]/reports/realized-gains/page.tsx": ({ book }) => ({ url: `/b/${book}/reports/realized-gains`, name: "Realized Gains", inBook: true }),
  "app/b/[bookId]/settings/page.tsx": ({ book }) => ({ url: `/b/${book}/settings`, name: "Settings", inBook: true }),
  "app/b/[bookId]/search/page.tsx": ({ book }) => ({ url: `/b/${book}/search`, name: "Search", inBook: true }),
  "app/b/[bookId]/securities/page.tsx": ({ book }) => ({ url: `/b/${book}/securities`, name: "Securities", inBook: true }),
  "app/b/[bookId]/securities/[id]/page.tsx": ({ book, security }) => ({ url: `/b/${book}/securities/${security}`, name: "Vanguard Total Stock Market", inBook: true }),
  "app/b/[bookId]/sync/page.tsx": ({ book }) => ({ url: `/b/${book}/sync`, name: "Sync", inBook: true }),
  "app/b/[bookId]/sync/tokens/page.tsx": ({ book }) => ({ url: `/b/${book}/sync/tokens`, name: "Bank connections", inBook: true }),
  "app/b/[bookId]/transactions/page.tsx": ({ book, checking }) => ({ url: `/b/${book}/transactions?accountId=${checking}`, name: "Checking", inBook: true }),
};

function title(name: string, bookName?: string) {
  return [name, bookName, "Counterpoise"].filter(Boolean).join(" | ");
}

async function seededIds(bookId: number): Promise<Ids> {
  const one = async (sql: string, ...params: unknown[]) => {
    const found = await rows<{ id: number; name?: string }>(sql, [bookId, ...params]);
    expect(found, sql).toHaveLength(1);
    return found[0];
  };
  const book = await one("SELECT id, name FROM books WHERE id = $1");
  return {
    book: bookId,
    bookName: book.name!,
    payee: (await one("SELECT id FROM payees WHERE book_id = $1 AND name = $2", "Whole Foods")).id,
    rule: (await one("SELECT id FROM recurring_rules WHERE book_id = $1 AND name = $2", "Monthly Rent")).id,
    security: (await one("SELECT id FROM securities WHERE book_id = $1 AND name = $2", "Vanguard Total Stock Market")).id,
    checking: (await one("SELECT id FROM accounts WHERE book_id = $1 AND name = $2", "Checking")).id,
  };
}

/** Navigates in the router, as a link does: the document is not loaded again. */
async function routerNavigate(page: Page, name: string) {
  await page.getByRole("navigation").getByRole("link", { name, exact: true }).first().click();
}

test.describe("document titles", () => {
  test("each page file has a row in this spec", () => {
    const files = pageFiles("app").sort();
    expect(files.length).toBeGreaterThan(15);
    expect(files).toEqual(Object.keys(PAGES).sort());
  });

  test("each page sets its own title on a full load", async ({ page, bookId }) => {
    const ids = await seededIds(bookId);
    for (const [file, row] of Object.entries(PAGES)) {
      const { url, name, inBook } = row(ids);
      // A blank page between two loads: a title cannot carry over.
      await page.goto("about:blank");
      await page.goto(url);
      await expect(page, `${file} at ${url}`).toHaveTitle(title(name, inBook ? ids.bookName : undefined));
    }
  });

  test("a router navigation replaces the title of the page before it", async ({ page, bookId }) => {
    const ids = await seededIds(bookId);
    await page.goto(`/b/${bookId}`);
    await expect(page).toHaveTitle(title("Dashboard", ids.bookName));
    for (const [link, name] of [
      ["Securities", "Securities"],
      ["Sync", "Sync"],
      ["Recurring", "Recurring Transactions"],
    ] as const) {
      await routerNavigate(page, link);
      await expect(page).toHaveTitle(title(name, ids.bookName));
    }
    // A detail page names its row when the row arrives; Back gives the list title again.
    await page.getByRole("link", { name: "Monthly Rent" }).first().click();
    await expect(page).toHaveTitle(title("Monthly Rent", ids.bookName));
    await page.goBack();
    await expect(page).toHaveTitle(title("Recurring Transactions", ids.bookName));
    await routerNavigate(page, "Dashboard");
    await expect(page).toHaveTitle(title("Dashboard", ids.bookName));
  });

  test("a path that no route has gets the not-found title", async ({ page }) => {
    await page.goto("/no-such-page");
    await expect(page).toHaveTitle(title("Page not found"));
  });

  test("a page whose code does not load gets the error title", async ({ page, bookId }) => {
    await page.goto(`/b/${bookId}`);
    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    // The tab reloaded for a stale chunk a moment ago, so the error page
    // shows and does not reload again (client/stale-chunk.ts).
    await page.evaluate(() => sessionStorage.setItem("counterpoise:stale-chunk-reload-at", String(Date.now())));
    await page.route("**/assets/*.js", (route) => route.abort());
    await routerNavigate(page, "Securities");
    await expect(page.getByRole("heading", { name: "This page did not load" })).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveTitle(title("This page did not load"));
  });
});

// The login page is in the first load of a signed-out user. The title hook is
// in that load too, and it must not bring the book code or the WASM core.
test.describe("login page load", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("requests no book code and no WASM", async ({ page }) => {
    const requested: string[] = [];
    page.on("request", (request) => requested.push(new URL(request.url()).pathname));
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Counterpoise" })).toBeVisible();
    await expect(page).toHaveTitle(title("Sign in"));
    await page.waitForLoadState("networkidle");
    const assets = requested.filter((path) => path.startsWith("/assets/"));
    // The check would pass on a load that fetched nothing.
    expect(assets.some((path) => /\/assets\/index-[^/]+\.js$/.test(path))).toBe(true);
    const book = assets.filter((path) =>
      /\.wasm$|\/(wasm-client|layout|BookAccountsProvider|BookChangesProvider|BookRoleProvider)-[^/]+\.js$/.test(path)
    );
    expect(book).toEqual([]);
  });
});
