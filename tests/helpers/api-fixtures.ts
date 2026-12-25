/**
 * Builders of API response bodies for component and page tests. Each one
 * gives a complete body of its schema in openapi/openapi.json, typed from
 * types/openapi.ts, so that a fetch mock answers as the server does. Give a
 * test only the fields that it is about; the defaults fill the rest.
 *
 * The DOM project checks each mocked success response of an operation of the
 * document against its schema (tests/setup-dom.ts). A hand-written partial
 * body fails that check: use these builders.
 */
import type {
  AccountNode,
  AccountRow,
  ApiKeyCreated,
  ApiKeyListItem,
  Book,
  BookMember,
  InvestmentPosition,
  InvestmentSplitRow,
  PayeeListItem,
  PayeeRow,
  SecurityDetail,
  SecurityDetailSecurity,
  SecurityListItem,
  SecurityPrice,
  SecurityPricePage,
  SecurityRow,
  SecuritySplit,
  SecuritySplitPage,
  Transaction,
  TransactionPage,
  TransactionSplit,
  User,
} from "@/types/openapi";

/** The timestamp of every fixture row, unless a test gives one. */
export const FIXTURE_TIMESTAMP = "2026-01-01T00:00:00Z";

export function apiUser(overrides: Partial<User> = {}): User {
  return { id: 1, username: "admin", ...overrides };
}

export function apiBook(overrides: Partial<Book> = {}): Book {
  return {
    id: 1,
    userId: 1,
    name: "Household",
    upcomingDays: 30,
    typesafeReconciliationEnabled: false,
    typesafeRevision: 0,
    createdAt: FIXTURE_TIMESTAMP,
    updatedAt: FIXTURE_TIMESTAMP,
    role: "owner",
    ...overrides,
  };
}

export function apiBookMember(overrides: Partial<BookMember> = {}): BookMember {
  return { userId: 1, username: "admin", role: "owner", createdAt: FIXTURE_TIMESTAMP, ...overrides };
}

export function apiAccountRow(overrides: Partial<AccountRow> = {}): AccountRow {
  return {
    id: 1,
    bookId: 1,
    name: "Checking",
    type: "asset",
    subtype: null,
    parentId: null,
    isActive: true,
    isFavorite: false,
    isInvestmentCash: false,
    icon: null,
    createdAt: FIXTURE_TIMESTAMP,
    updatedAt: FIXTURE_TIMESTAMP,
    ...overrides,
  };
}

/** An account of the list of `GET /api/b/{bookId}/accounts`. */
export function apiAccount(overrides: Partial<AccountNode> = {}): AccountNode {
  const { balance = 0, hasTransactions = false, children = [], ...row } = overrides;
  return { ...apiAccountRow(row), balance, hasTransactions, children };
}

export function apiPayeeRow(overrides: Partial<PayeeRow> = {}): PayeeRow {
  return { id: 1, bookId: 1, name: "Payee", createdAt: FIXTURE_TIMESTAMP, ...overrides };
}

/** A payee of the list of `GET /api/b/{bookId}/payees`. */
export function apiPayee(overrides: Partial<PayeeListItem> = {}): PayeeListItem {
  return { id: 1, name: "Payee", lastTransactionDate: null, transactionCount: 0, ...overrides };
}

export function apiSecurityRow(overrides: Partial<SecurityRow> = {}): SecurityRow {
  return {
    id: 1,
    bookId: 1,
    name: "Vanguard Total Stock Market ETF",
    symbol: "VTI",
    securityType: "etf",
    fetchPrices: true,
    fixedPriceMicros: null,
    promptPrices: true,
    createdAt: FIXTURE_TIMESTAMP,
    ...overrides,
  };
}

/** A security of the list of `GET /api/b/{bookId}/securities`. */
export function apiSecurity(overrides: Partial<SecurityListItem> = {}): SecurityListItem {
  return {
    id: 1,
    name: "Vanguard Total Stock Market ETF",
    symbol: "VTI",
    securityType: "etf",
    fetchPrices: true,
    fixedPriceMicros: null,
    promptPrices: true,
    sharesMicros: 0,
    costBasisCents: 0,
    priceMicros: null,
    priceDate: null,
    marketValueCents: null,
    incomeCents: 0,
    ...overrides,
  };
}

export function apiSecurityDetailSecurity(overrides: Partial<SecurityDetailSecurity> = {}): SecurityDetailSecurity {
  const { latestPriceMicros = null, latestPriceDate = null, ...row } = overrides;
  return { ...apiSecurityRow(row), latestPriceMicros, latestPriceDate };
}

/** The body of `GET /api/b/{bookId}/securities/{id}/detail`. */
export function apiSecurityDetail(
  overrides: { security?: Partial<SecurityDetailSecurity> } & Partial<Omit<SecurityDetail, "security">> = {},
): SecurityDetail {
  const { security, positionsByAccount = [], splits = [] } = overrides;
  return { security: apiSecurityDetailSecurity(security), positionsByAccount, splits };
}

export function apiSecurityPrice(overrides: Partial<SecurityPrice> = {}): SecurityPrice {
  return { priceDate: "2026-01-02", priceMicros: 100_000_000, source: null, ...overrides };
}

/** The body of `GET /api/b/{bookId}/securities/{id}/prices`. */
export function apiSecurityPricePage(overrides: Partial<SecurityPricePage> = {}): SecurityPricePage {
  const prices = overrides.prices ?? [];
  return { prices, totalCount: prices.length, hasMore: false, ...overrides };
}

export function apiSecuritySplit(overrides: Partial<SecuritySplit> = {}): SecuritySplit {
  return {
    id: 1,
    transactionId: 1,
    transactionDate: "2026-01-02",
    transactionDescription: null,
    accountId: 1,
    accountName: "Brokerage",
    action: "buy",
    sharesMicros: 1_000_000,
    priceMicros: 100_000_000,
    feesCents: 0,
    splitNumerator: null,
    splitDenominator: null,
    ...overrides,
  };
}

/** The body of `GET /api/b/{bookId}/securities/{id}/splits`. */
export function apiSecuritySplitPage(overrides: Partial<SecuritySplitPage> = {}): SecuritySplitPage {
  const splits = overrides.splits ?? [];
  return { splits, totalCount: splits.length, hasMore: false, ...overrides };
}

export function apiPosition(overrides: Partial<InvestmentPosition> = {}): InvestmentPosition {
  return {
    securityId: 1,
    securityName: "Vanguard Total Stock Market ETF",
    securitySymbol: "VTI",
    sharesMicros: 0,
    costBasisCents: 0,
    priceMicros: null,
    priceDate: null,
    marketValueCents: null,
    ...overrides,
  };
}

/**
 * A split of a transaction. Give `account` to name the account; its id is
 * `accountId` unless the account gives its own.
 */
export function apiSplit(
  overrides: Partial<Omit<TransactionSplit, "account">> & { account?: Partial<AccountRow> } = {},
): TransactionSplit {
  const { account, ...split } = overrides;
  const accountId = split.accountId ?? account?.id ?? 1;
  return {
    id: 1,
    bookId: 1,
    transactionId: 1,
    amount: 0,
    ...split,
    accountId,
    account: apiAccountRow({ ...account, id: accountId }),
  };
}

export function apiInvestmentSplit(
  overrides: Partial<Omit<InvestmentSplitRow, "security" | "account">> & {
    security?: Partial<SecurityRow>;
    account?: Partial<AccountRow> | null;
  } = {},
): InvestmentSplitRow {
  const { security, account, ...split } = overrides;
  const securityId = split.securityId ?? security?.id ?? 1;
  const accountId = split.accountId === undefined ? (account?.id ?? null) : split.accountId;
  return {
    id: 1,
    bookId: 1,
    transactionId: 1,
    action: "buy",
    sharesMicros: 1_000_000,
    priceMicros: 100_000_000,
    feesCents: 0,
    splitNumerator: null,
    splitDenominator: null,
    ...split,
    accountId,
    securityId,
    security: apiSecurityRow({ ...security, id: securityId }),
    account: account === null || accountId === null ? null : apiAccountRow({ ...account, id: accountId }),
  };
}

/**
 * A transaction as the transaction routes give it. `payee` takes a name or
 * the fields of a payee row; `payeeId` follows it.
 */
export function apiTransaction(
  overrides: Partial<Omit<Transaction, "payee">> & { payee?: Partial<PayeeRow> | string | null } = {},
): Transaction {
  const { payee, ...transaction } = overrides;
  const payeeRow = payee == null
    ? null
    : apiPayeeRow(typeof payee === "string" ? { name: payee, id: transaction.payeeId ?? 1 } : payee);
  return {
    id: 1,
    bookId: 1,
    date: "2026-01-02",
    description: null,
    checkNumber: null,
    notes: null,
    isReconciled: false,
    isFloating: false,
    recurringRuleId: null,
    createdBy: null,
    updatedBy: null,
    createdAt: FIXTURE_TIMESTAMP,
    updatedAt: FIXTURE_TIMESTAMP,
    splits: [],
    investmentSplits: [],
    ...transaction,
    payeeId: transaction.payeeId ?? payeeRow?.id ?? null,
    payee: payeeRow,
  };
}

/** The body of a paged `GET /api/b/{bookId}/transactions`. */
export function apiTransactionPage(overrides: Partial<TransactionPage> = {}): TransactionPage {
  const transactions = overrides.transactions ?? [];
  return { transactions, startingBalance: 0, totalCount: transactions.length, ...overrides };
}

export function apiKeyListItem(overrides: Partial<ApiKeyListItem> = {}): ApiKeyListItem {
  return {
    id: 1,
    name: "Key",
    keyPrefix: "cpk_abcd",
    lastUsedAt: null,
    createdAt: FIXTURE_TIMESTAMP,
    bookIds: null,
    readOnly: false,
    expiresAt: null,
    ...overrides,
  };
}

export function apiKeyCreated(overrides: Partial<ApiKeyCreated> = {}): ApiKeyCreated {
  return {
    id: 1,
    name: "Key",
    key: "cpk_abcdefghijklmnopqrstuvwxyz",
    keyPrefix: "cpk_abcd",
    createdAt: FIXTURE_TIMESTAMP,
    bookIds: null,
    readOnly: false,
    expiresAt: null,
    ...overrides,
  };
}
