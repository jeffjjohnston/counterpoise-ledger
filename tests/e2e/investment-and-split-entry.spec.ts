import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./fixtures";

// The money flows with more than two lines, entered through the real form and
// saved by the real server. The DOM tests pin what the form sends, and the
// HTTP tests what the server takes; only this spec proves that the two agree
// and that the register and the positions show the result.

type Account = { id: number; name: string; children?: Account[] };

const register = (page: Page) => page.getByRole("table", { name: "Transactions" });
const rowOf = (page: Page, payee: string) => register(page).locator("tbody tr").filter({ hasText: payee });

/** The IDs of the book's accounts by name. */
async function accountIds(page: Page, bookId: number): Promise<Map<string, number>> {
  const response = await page.request.get(`/api/b/${bookId}/accounts?includeInactive=true`);
  expect(response.ok()).toBe(true);
  const ids = new Map<string, number>();
  const visit = (accounts: Account[]) => {
    for (const account of accounts) {
      ids.set(account.name, account.id);
      visit(account.children ?? []);
    }
  };
  visit(await response.json());
  return ids;
}

async function createExpenseAccount(page: Page, bookId: number, name: string) {
  const response = await page.request.post(`/api/b/${bookId}/accounts`, { data: { name, type: "expense" } });
  expect(response.ok()).toBe(true);
}

/** Types in a combobox and picks the option that starts with `text`. */
async function pick(scope: Page | Locator, label: string, text: string) {
  const field = scope.getByLabel(label, { exact: true });
  await field.click();
  await field.fill(text);
  await scope.getByRole("option").filter({ hasText: text }).first().click();
}

/** The amounts of the one transaction with `payee`, by account, and its
 * investment splits, as the server has them. */
async function savedTransaction(page: Page, bookId: number, payee: string) {
  const response = await page.request.get(`/api/b/${bookId}/transactions`);
  expect(response.ok()).toBe(true);
  const transactions = await response.json() as Array<{
    payee: { name: string } | null;
    splits: Array<{ amount: number; account: { name: string } }>;
    investmentSplits: Array<{ action: string; sharesMicros: number; priceMicros: number; feesCents: number }>;
  }>;
  const saved = transactions.filter((transaction) => transaction.payee?.name === payee);
  expect(saved).toHaveLength(1);
  const [{ splits, investmentSplits }] = saved;
  return {
    amounts: Object.fromEntries(splits.map((split) => [split.account.name, split.amount])),
    investmentSplits,
  };
}

/** Opens the page of VTI and gives its Brokerage row of "Positions by Account". */
async function openVtiPosition(page: Page, bookId: number) {
  await page.goto(`/b/${bookId}/securities`);
  await page.getByRole("link", { name: "Vanguard Total Stock Market" }).click();
  return page
    .locator("table")
    .filter({ has: page.getByRole("columnheader", { name: "Cost Basis" }) })
    .filter({ has: page.getByRole("columnheader", { name: "Account" }) })
    .first()
    .locator("tbody tr")
    .filter({ hasText: "Brokerage" });
}

test.describe("investment and split entry", () => {
  test("enters a buy and a sell, and the register and the position show them", async ({ page, bookId }) => {
    await createExpenseAccount(page, bookId, "Trading Fees");
    const brokerage = (await accountIds(page, bookId)).get("Brokerage");
    expect(brokerage).toBeTruthy();

    // The buy, in the quick-entry form above the desktop register. The seed
    // holds 4 VTI at $250: this adds 10 at $260.50.
    await page.goto(`/b/${bookId}/transactions?accountId=${brokerage}`);
    await expect(register(page).locator("tbody tr").first()).toBeVisible();
    await page.getByRole("button", { name: "Investment", exact: true }).click();
    await page.getByPlaceholder("Payee", { exact: true }).fill("Broker buy");
    await pick(page, "Security", "VTI");
    await expect(page.getByLabel("Action", { exact: true })).toHaveValue("buy");
    await pick(page, "Fee/Expense Account", "Trading Fees");
    await page.getByLabel("Shares", { exact: true }).fill("10");
    await page.getByLabel("Price", { exact: true }).fill("260.50");
    await page.getByLabel("Fee", { exact: true }).fill("4.95");
    await expect(page.getByTestId("investment-total")).toHaveText("$2,609.95");
    await page.getByRole("button", { name: "Add Transaction" }).click();

    const buy = rowOf(page, "Broker buy");
    await expect(buy).toHaveCount(1);
    await expect(buy).toContainText("BUY");
    await expect(buy).toContainText("VTI");
    // Activity, Shares, Price, then the cash that left the account.
    await expect(buy.getByRole("cell", { name: "10", exact: true })).toBeVisible();
    await expect(buy.getByRole("cell", { name: "$260.50", exact: true })).toBeVisible();
    await expect(buy.getByRole("cell", { name: "−$2,609.95", exact: true })).toBeVisible();
    expect(await savedTransaction(page, bookId, "Broker buy")).toEqual({
      amounts: { "Brokerage": 260_500, "Brokerage (Cash)": -260_995, "Trading Fees": 495 },
      investmentSplits: [
        expect.objectContaining({ action: "buy", sharesMicros: 10_000_000, priceMicros: 260_500_000, feesCents: 495 }),
      ],
    });
    await expect((await openVtiPosition(page, bookId)).getByRole("cell").nth(1)).toHaveText("14");

    // The sell, in the full layout of the form: the sheet that a phone opens.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/b/${bookId}/transactions?accountId=${brokerage}`);
    await page.getByRole("button", { name: "New transaction" }).click();
    const sheet = page.getByRole("dialog", { name: "New Transaction" });
    await sheet.getByRole("button", { name: "Investment", exact: true }).click();
    await sheet.getByLabel("Payee", { exact: true }).fill("Broker sell");
    await pick(sheet, "Security", "VTI");
    await sheet.getByLabel("Action", { exact: true }).selectOption("sell");
    await pick(sheet, "Fee/Expense Account", "Trading Fees");
    await sheet.getByLabel("Shares", { exact: true }).fill("6");
    await sheet.getByLabel("Price", { exact: true }).fill("300");
    await sheet.getByLabel("Fee", { exact: true }).fill("4.95");
    await expect(sheet.getByTestId("investment-total")).toHaveText("$1,795.05");
    await sheet.getByRole("button", { name: "Add Transaction" }).click();
    await expect(sheet).toBeHidden();

    await page.setViewportSize({ width: 1280, height: 720 });
    const sell = rowOf(page, "Broker sell");
    await expect(sell).toHaveCount(1);
    await expect(sell).toContainText("SELL");
    await expect(sell.getByRole("cell", { name: "6", exact: true })).toBeVisible();
    await expect(sell.getByRole("cell", { name: "$300.00", exact: true })).toBeVisible();
    await expect(sell.getByRole("cell", { name: "+$1,795.05", exact: true })).toBeVisible();
    // The shares stay positive: the action gives the direction.
    expect(await savedTransaction(page, bookId, "Broker sell")).toEqual({
      amounts: { "Brokerage": -180_000, "Brokerage (Cash)": 179_505, "Trading Fees": 495 },
      investmentSplits: [
        expect.objectContaining({ action: "sell", sharesMicros: 6_000_000, priceMicros: 300_000_000, feesCents: 495 }),
      ],
    });

    // 4 + 10 - 6 shares. FIFO sold the 4 seeded shares and 2 of the new ones.
    const position = await openVtiPosition(page, bookId);
    await expect(position.getByRole("cell").nth(1)).toHaveText("8");
    // The basis of the 8 that stay has their part of the fee: 8/10 of $2,609.95.
    await expect(position.getByRole("cell").nth(2)).toHaveText("$2,087.96");
  });

  test("enters a paycheck split three ways, and each account register shows its line", async ({ page, bookId }) => {
    await createExpenseAccount(page, bookId, "Income Tax");
    await page.goto(`/b/${bookId}/transactions`);
    await expect(register(page).locator("tbody tr").first()).toBeVisible();

    await page.getByRole("button", { name: "Journal", exact: true }).click();
    await page.getByPlaceholder("Payee", { exact: true }).fill("Split paycheck");
    await pick(page, "Account, line 1", "Checking");
    await page.getByLabel("Debit, line 1").fill("3812.34");
    await pick(page, "Account, line 2", "Income Tax");
    await page.getByLabel("Debit, line 2").fill("1187.66");
    await expect(page.getByText("Off by $5,000.00")).toBeVisible();
    // A new line takes the amount that balances the entry.
    await page.getByRole("button", { name: "+ Add Line" }).click();
    await expect(page.getByLabel("Credit, line 3")).toHaveValue("5000.00");
    await pick(page, "Account, line 3", "Salary");
    await expect(page.getByText("Balanced", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Add Transaction" }).click();

    await expect(rowOf(page, "Split paycheck")).toHaveCount(1);
    const { amounts } = await savedTransaction(page, bookId, "Split paycheck");
    expect(amounts).toEqual({ "Checking": 381_234, "Income Tax": 118_766, "Salary": -500_000 });

    const ids = await accountIds(page, bookId);
    for (const [name, amount] of [["Checking", "$3,812.34"], ["Income Tax", "$1,187.66"], ["Salary", "$5,000.00"]]) {
      await page.goto(`/b/${bookId}/transactions?accountId=${ids.get(name)}`);
      await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
      await expect(rowOf(page, "Split paycheck")).toContainText(amount);
    }
  });
});
