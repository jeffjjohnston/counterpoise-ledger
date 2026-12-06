import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAccount, createBook, createRecurringRule, createSecurity, resetTestDatabase, setupTestDatabase } from "../helpers/db-utils";
import { sessionHttpClient, startHttpTestServer } from "../helpers/http-parity";
import { recreateBody } from "@/lib/transaction-requests";
import type { TransactionWithSplits } from "@/types";

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

/** What Undo must bring back: everything but the IDs and the timestamps. */
function kept(transaction: TransactionWithSplits) {
  return {
    date: transaction.date,
    description: transaction.description,
    notes: transaction.notes,
    checkNumber: transaction.checkNumber,
    payee: transaction.payee?.name ?? null,
    isFloating: transaction.isFloating,
    isReconciled: transaction.isReconciled,
    recurringRuleId: transaction.recurringRuleId,
    splits: transaction.splits.map(({ accountId, amount }) => ({ accountId, amount })),
    investmentSplits: transaction.investmentSplits.map(
      ({ securityId, action, sharesMicros, priceMicros, feesCents, splitNumerator, splitDenominator }) => ({
        securityId, action, sharesMicros, priceMicros, feesCents, splitNumerator, splitDenominator,
      })
    ),
  };
}

// Undo after a delete posts recreateBody() of the deleted transaction.
describe("transaction undo HTTP round trip", () => {
  let baseUrl: string;
  let stop: () => Promise<void>;
  let client: Awaited<ReturnType<typeof sessionHttpClient>>;

  beforeAll(async () => {
    await setupTestDatabase();
    ({ baseUrl, stop } = await startHttpTestServer());
  }, 120_000);
  beforeEach(async () => {
    await resetTestDatabase();
    client = await sessionHttpClient(baseUrl);
  });
  afterAll(async () => { await stop?.(); });

  const roundTrip = async (body: unknown) => {
    const created = await client.request("/api/b/1/transactions", json("POST", body));
    expect(created.status).toBe(200);
    const { id } = (await created.json()) as { id: number };
    const before = (await (await client.request(`/api/b/1/transactions/${id}`)).json()) as TransactionWithSplits;
    const query = new URLSearchParams({ expectedUpdatedAt: String(before.updatedAt) });
    expect((await client.request(`/api/b/1/transactions/${id}?${query}`, { method: "DELETE" })).status).toBe(200);

    const restored = await client.request("/api/b/1/transactions", json("POST", recreateBody(before)));
    expect(restored.status).toBe(200);
    const { id: newId } = (await restored.json()) as { id: number };
    const after = (await (await client.request(`/api/b/1/transactions/${newId}`)).json()) as TransactionWithSplits;
    expect(kept(after)).toEqual(kept(before));
  };

  it("brings back a reconciled transaction with a payee, a memo and a check number", async () => {
    const checking = await createAccount({ name: "Checking", type: "asset", subtype: "bank" });
    const groceries = await createAccount({ name: "Groceries", type: "expense" });
    await roundTrip({
      date: "2026-03-04", description: "Weekly shop", notes: "Paid by card", checkNumber: "1042",
      payeeName: "Grocer", isReconciled: true,
      splits: [{ accountId: groceries.id, amount: 4210 }, { accountId: checking.id, amount: -4210 }],
    });
  });

  it("brings back the recurring rule of a transaction, and refuses a rule of another book", async () => {
    const checking = await createAccount({ name: "Checking", type: "asset", subtype: "bank" });
    const rent = await createAccount({ name: "Rent", type: "expense" });
    const templateSplits = [{ accountId: rent.id, amount: 150000 }, { accountId: checking.id, amount: -150000 }];
    const rule = await createRecurringRule({ name: "Rent", frequency: "monthly", startDate: "2026-01-01", nextDate: "2026-04-01", templateSplits });
    await roundTrip({
      date: "2026-03-01", recurringRuleId: rule.id,
      splits: [{ accountId: rent.id, amount: 150000 }, { accountId: checking.id, amount: -150000 }],
    });
    const listed = await (await client.request(`/api/b/1/transactions?recurringRuleId=${rule.id}`)).json();
    expect(JSON.stringify(listed)).toContain('"recurringRuleId":' + rule.id);

    const other = await createBook({ name: "Other" });
    const elsewhere = await createAccount({ name: "Elsewhere", type: "asset", bookId: other.id });
    const theirs = await createAccount({ name: "Theirs", type: "expense", bookId: other.id });
    const foreign = await createRecurringRule({
      name: "Theirs", frequency: "monthly", startDate: "2026-01-01", nextDate: "2026-04-01", bookId: other.id,
      templateSplits: [{ accountId: theirs.id, amount: 100 }, { accountId: elsewhere.id, amount: -100 }],
    });
    const refused = await client.request("/api/b/1/transactions", json("POST", {
      date: "2026-03-01", recurringRuleId: foreign.id,
      splits: [{ accountId: rent.id, amount: 100 }, { accountId: checking.id, amount: -100 }],
    }));
    expect([refused.status, await refused.json()]).toEqual([400, { error: "Invalid recurringRuleId" }]);
  });

  it("brings back a floating transaction and an investment buy", async () => {
    const checking = await createAccount({ name: "Checking", type: "asset", subtype: "bank" });
    const rent = await createAccount({ name: "Rent", type: "expense" });
    await roundTrip({
      date: "2026-03-01", isFloating: true,
      splits: [{ accountId: rent.id, amount: 150000 }, { accountId: checking.id, amount: -150000 }],
    });

    const brokerage = await createAccount({ name: "Brokerage", type: "asset", subtype: "investment" });
    const cash = await createAccount({
      name: "Brokerage Cash", type: "asset", subtype: "cash", parentId: brokerage.id, isInvestmentCash: true,
    });
    const vti = await createSecurity({ name: "Total Market", symbol: "VTI", securityType: "etf" });
    await roundTrip({
      date: "2026-03-02",
      splits: [{ accountId: brokerage.id, amount: 20000 }, { accountId: cash.id, amount: -20000 }],
      investmentSplits: [{ securityId: vti.id, action: "buy", sharesMicros: 2_000_000, priceMicros: 100_000_000, feesCents: 0 }],
    });
  });
});
