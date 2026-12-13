// The saves of the web transaction editor, against the real server. The
// payloads come from the editor's own helpers
// (components/transactions/transaction-form-fields.ts) and the register's
// draft key (lib/idempotency-key.ts), so each test checks what the editor
// sends, and the rows that the server keeps.
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildInvestmentEntry,
  buildSubmitPayload,
  editFieldsFromTransaction,
  type SubmitFields,
} from "@/components/transactions/transaction-form-fields";
import { DraftIdempotencyKey } from "@/lib/idempotency-key";
import type { InvestmentSplitInput, TransactionWithSplits } from "@/types";
import { resetTestDatabase, setupTestDatabase } from "../helpers/db-utils";
import { sessionHttpClient, startHttpTestServer } from "../helpers/http-parity";
import { rustBinary } from "../helpers/rust-binaries";
import { count, rows, scalar } from "../helpers/sql";
import { workerDatabasePath } from "../helpers/test-database";

const run = promisify(execFile);

/** Imports tests/fixtures/moneydance-edge-cases.json into book 1 with `ledger-cli`. */
async function importEdgeCases() {
  await run(
    rustBinary("ledger-cli"),
    ["import-moneydance", path.resolve("tests/fixtures/moneydance-edge-cases.json"), "--book-id", "1", "--allow-partial"],
    {
      env: {
        ...process.env,
        DATABASE_PATH: workerDatabasePath(),
        DATABASE_URL: "",
        TZ: Intl.DateTimeFormat().resolvedOptions().timeZone,
      },
    }
  );
}

type Account = {
  id: number;
  name: string;
  type: string;
  subtype: string | null;
  parentId: number | null;
  isActive: boolean;
  isInvestmentCash: boolean;
};

/** Every account of book 1, as the register's account list holds them. */
const bookAccounts = () =>
  rows<Account>(
    "SELECT id, name, type, subtype, parent_id, is_active, is_investment_cash FROM accounts WHERE book_id = 1"
  );

/**
 * The splits that the editor saves for a saved transaction that the user
 * does not change: the stored lines in simple or journal mode, and in
 * investment mode the splits that useInvestmentEntry builds from the fields,
 * with the cash account of the investment account.
 */
function editorEntry(transaction: TransactionWithSplits, accounts: Account[]) {
  const fields = editFieldsFromTransaction(transaction);
  if (fields.mode !== "investment" || !fields.investment) return { splits: fields.splits };
  const restored = fields.investment;
  const cash = accounts.find(
    (account) => account.parentId === restored.accountId && account.isInvestmentCash && account.isActive
  );
  const cents = (text: string | undefined) => Math.round(Number(text ?? "0") * 100);
  const micros = (text: string) => Math.round(Number(text) * 1_000_000);
  const built = buildInvestmentEntry({
    action: restored.action as InvestmentSplitInput["action"],
    securityId: restored.securityId,
    securityAccountId: restored.accountId!,
    cashAccountId: cash!.id,
    incomeAccountId: restored.incomeAccountId ?? 0,
    feeAccountId: restored.feeAccountId ?? null,
    sharesMicros: micros(restored.shares),
    priceMicros: micros(restored.price),
    feesCents: cents(restored.fee),
    incomeCents: cents(restored.action === "capGain" ? restored.capGainAmount : restored.dividendAmount),
    splitNumerator: Number(restored.splitNumerator),
    splitDenominator: Number(restored.splitDenominator),
  });
  return { splits: built.splits, investmentSplits: [built.investmentSplit] };
}

/** The fields of the form for a saved transaction, as the editor fills them. */
function formFields(transaction: TransactionWithSplits, isEdit: boolean): SubmitFields {
  const fields = editFieldsFromTransaction(transaction);
  return {
    date: fields.date,
    description: fields.description,
    notes: fields.notes,
    checkNumber: fields.checkNumber,
    payeeName: fields.payeeName,
    isReconciled: fields.isReconciled,
    isFloating: fields.isFloating,
    hasBankAccountInvolved: transaction.splits.some((split) => split.account.subtype === "bank"),
    isEdit,
  };
}

describe("the saves of the web transaction editor", () => {
  let stop: () => Promise<void>;
  let client: Awaited<ReturnType<typeof sessionHttpClient>>;

  beforeAll(async () => {
    await setupTestDatabase();
    await resetTestDatabase();
    // Before the server starts, so that the server reads the imported rows.
    await importEdgeCases();
    let baseUrl: string;
    ({ baseUrl, stop } = await startHttpTestServer());
    client = await sessionHttpClient(baseUrl);
  }, 120_000);
  afterAll(async () => { await stop?.(); });

  const load = async (id: number) => {
    const response = await client.request(`/api/b/1/transactions/${id}`);
    expect(response.status).toBe(200);
    return (await response.json()) as TransactionWithSplits;
  };
  const save = async (transaction: TransactionWithSplits, payload: object) => {
    const response = await client.request(`/api/b/1/transactions/${transaction.id}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      // putTransaction (lib/transaction-requests.ts) adds the revision.
      body: JSON.stringify({ ...payload, expectedUpdatedAt: transaction.updatedAt }),
    });
    expect(response.status).toBe(200);
  };
  /** An active bank account and an active expense account of the import. */
  const coffeeAccounts = async () => {
    const accounts = await bookAccounts();
    const asset = accounts.find((account) => account.subtype === "bank" && account.isActive);
    const expense = accounts.find((account) => account.type === "expense" && account.isActive);
    expect(asset && expense).toBeTruthy();
    return { asset: asset!, expense: expense! };
  };
  const ledger = (transaction: TransactionWithSplits) =>
    transaction.splits
      .map((split) => ({ accountId: split.accountId, amount: split.amount }))
      .sort((a, b) => a.accountId - b.accountId);
  const investment = (transaction: TransactionWithSplits) =>
    (transaction.investmentSplits ?? []).map(({ id: _id, ...split }) => split);

  // An imported trade that investment mode cannot write again opens in journal mode.
  it("keeps every split of an imported buy paid from Checking when only the description changes", async () => {
    const id = await scalar<number>(
      "SELECT id FROM transactions WHERE book_id = 1 AND description = 'Buy CCC from Checking'"
    );
    const before = await load(id);
    // The Checking credit of $1,000.00 is the funding account of the buy.
    const checking = before.splits.find((split) => split.account.subtype === "bank");
    expect(checking?.amount).toBe(-100000);

    const accounts = await bookAccounts();
    await save(
      before,
      buildSubmitPayload({ ...formFields(before, true), description: "Buy CCC" }, editorEntry(before, accounts))
    );

    const after = await load(id);
    expect(after.description).toBe("Buy CCC");
    expect(ledger(after)).toEqual(ledger(before));
    expect(investment(after)).toEqual(investment(before));
  });

  it("keeps an imported buy paid from the brokerage cash account editable in investment mode", async () => {
    const id = await scalar<number>("SELECT id FROM transactions WHERE book_id = 1 AND description = 'Buy BBB'");
    const before = await load(id);
    expect(editFieldsFromTransaction(before).mode).toBe("investment");

    const accounts = await bookAccounts();
    await save(before, buildSubmitPayload(formFields(before, true), editorEntry(before, accounts)));

    const after = await load(id);
    expect(ledger(after)).toEqual(ledger(before));
    expect(investment(after)).toEqual(investment(before));
  });

  // A note that the user clears in the editor is cleared.
  describe("notes", () => {
    const create = async (notes: string, draft = new DraftIdempotencyKey()) => {
      const { asset, expense } = await coffeeAccounts();
      const payload = buildSubmitPayload(
        {
          date: "2024-06-01",
          description: "Coffee",
          notes,
          checkNumber: "",
          payeeName: "",
          isReconciled: false,
          isFloating: false,
          hasBankAccountInvolved: false,
          isEdit: false,
        },
        { splits: [{ accountId: expense.id, amount: 500 }, { accountId: asset.id, amount: -500 }] }
      );
      const response = await client.request("/api/b/1/transactions", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": draft.keyFor(payload) },
        body: JSON.stringify(payload),
      });
      expect(response.status).toBe(200);
      return (await response.json()) as TransactionWithSplits;
    };

    it("clears the notes that the user empties in the editor", async () => {
      const created = await create("Paid for two");
      const before = await load(created.id);
      expect(before.notes).toBe("Paid for two");

      const fields = editFieldsFromTransaction(before);
      await save(before, buildSubmitPayload({ ...formFields(before, true), notes: "" }, { splits: fields.splits }));

      expect((await load(created.id)).notes).toBeNull();
    });

    it("keeps the notes when an update leaves the field out", async () => {
      const created = await create("Keep me");
      const before = await load(created.id);

      await save(before, { description: "Coffee beans" });

      const after = await load(created.id);
      expect(after.description).toBe("Coffee beans");
      expect(after.notes).toBe("Keep me");
    });

    it("saves a new transaction with blank notes", async () => {
      const created = await create("   ");
      expect((await load(created.id)).notes).toBeNull();
    });
  });

  // A save sent again after a lost response makes no second transaction.
  describe("the register's draft key", () => {
    const coffee = async () => {
      const { asset, expense } = await coffeeAccounts();
      return {
        date: "2024-06-02",
        description: "Lost coffee",
        splits: [
          { accountId: expense.id, amount: 500 },
          { accountId: asset.id, amount: -500 },
        ],
      };
    };
    const post = (body: object, draft: DraftIdempotencyKey) =>
      client.request("/api/b/1/transactions", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": draft.keyFor(body) },
        body: JSON.stringify(body),
      });
    const persisted = (description: string) =>
      count("transactions", "book_id = 1 AND description = $1", [description]);

    it("makes one transaction when a save is sent again after a lost response", async () => {
      const draft = new DraftIdempotencyKey();
      const body = await coffee();
      // The server commits the first save; the browser never reads the answer.
      const first = await post(body, draft);
      expect(first.status).toBe(200);
      const original = (await first.json()) as TransactionWithSplits;

      const again = await post(body, draft);
      expect(again.status).toBe(200);
      expect(again.headers.get("idempotent-replayed")).toBe("true");
      expect(((await again.json()) as TransactionWithSplits).id).toBe(original.id);
      expect(await persisted("Lost coffee")).toBe(1);

      // The save is done: the next entry is a new draft, also with the same contents.
      draft.clear();
      expect((await post(body, draft)).status).toBe(200);
      expect(await persisted("Lost coffee")).toBe(2);
    });

    it("sends a corrected save with a new key, which the server accepts", async () => {
      const draft = new DraftIdempotencyKey();
      const body = await coffee();
      expect((await post({ ...body, description: "Coffe" }, draft)).status).toBe(200);

      const corrected = await post({ ...body, description: "Coffee corrected" }, draft);
      expect(corrected.status).toBe(200);
      expect(await persisted("Coffee corrected")).toBe(1);
    });
  });
});
