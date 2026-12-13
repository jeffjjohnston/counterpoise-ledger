import { afterEach, describe, expect, it } from "vitest";
import {
  clearRegisterViews, registerSession, firstRegisterLimit, localDateString, readRegisterView, registerContextKey, registerPageUrl,
  registerSnapshotUrls, registerViewStorageKey,
} from "@/lib/first-requests";
import { toDateString } from "@/lib/wasm-client";

afterEach(() => sessionStorage.clear());

it("invalidates pending saves and clears only register state on sign out", () => {
  const session = registerSession();
  sessionStorage.setItem(registerViewStorageKey("one"), "a");
  sessionStorage.setItem(registerViewStorageKey("two"), "b");
  sessionStorage.setItem("other", "keep");
  clearRegisterViews();
  expect(registerSession()).not.toBe(session);
  expect(sessionStorage.length).toBe(1);
  expect(sessionStorage.getItem("other")).toBe("keep");
});

describe("localDateString", () => {
  // The route loader uses this before the WASM core arrives, and the register
  // hook uses the core. The two dates are part of a URL that must be equal.
  it.each([
    new Date(2026, 0, 1), new Date(2026, 11, 31, 23, 59, 59), new Date(2024, 1, 29),
    new Date(1999, 8, 9, 0, 0, 0), new Date(),
  ])("gives the same text as the WASM core for %s", (date) => {
    expect(localDateString(date)).toBe(toDateString(date));
  });
});

describe("the register URLs", () => {
  it("names the account with registerAccountId and no filter", () => {
    expect(registerPageUrl("2", 0, 50, { selectedAccountId: 9, startDate: "", endDate: "", selectedPayeeId: null }))
      .toBe("/api/b/2/transactions?limit=50&offset=0&includeMeta=true&registerAccountId=9");
  });

  it("adds the filters and the transaction to include", () => {
    const url = registerPageUrl("2", 50, 50, {
      selectedAccountId: null, startDate: "2026-01-01", endDate: "2026-01-31", selectedPayeeId: 4, ensureId: 77,
    });
    expect(url).toBe("/api/b/2/transactions?limit=50&offset=50&includeMeta=true&ensureId=77&startDate=2026-01-01&endDate=2026-01-31&payeeId=4");
  });

  it("gives the panel URLs of one account", () => {
    expect(registerSnapshotUrls("2", 9, "2026-12-09", true)).toEqual({
      accounts: "/api/b/2/accounts?includeInactive=true&asOfDate=2026-12-09",
      accountValues: "/api/b/2/investments/account-values?asOfDate=2026-12-09",
      payees: "/api/b/2/payees",
      projected: "/api/b/2/recurring/projected?accountId=9",
      pending: "/api/b/2/sync/pending-transactions?accountId=9",
    });
    expect(registerSnapshotUrls("2", null, "2026-12-09", false)).toMatchObject({
      projected: null, pending: "/api/b/2/sync/pending-transactions",
    });
  });
});

describe("the saved register view", () => {
  const key = registerContextKey("2", 9, "", "", null, false);

  it("reads a stored view and gives its row count as the first limit", () => {
    sessionStorage.setItem(registerViewStorageKey(key), JSON.stringify({ count: 120, scrollTop: 300 }));
    const view = readRegisterView(key);
    expect(view).toEqual({ count: 120, scrollTop: 300 });
    expect(firstRegisterLimit(view)).toBe(120);
  });

  it("uses one page when no view is stored, and at most 500 rows", () => {
    expect(readRegisterView(key)).toBeNull();
    expect(firstRegisterLimit(null)).toBe(50);
    sessionStorage.setItem(registerViewStorageKey(key), JSON.stringify({ count: 9000, scrollTop: 0 }));
    expect(firstRegisterLimit(readRegisterView(key))).toBe(500);
  });

  it("ignores a stored value that is not a view", () => {
    sessionStorage.setItem(registerViewStorageKey(key), "{not json");
    expect(readRegisterView(key)).toBeNull();
    sessionStorage.setItem(registerViewStorageKey(key), JSON.stringify({ count: 0, scrollTop: 0 }));
    expect(readRegisterView(key)).toBeNull();
  });
});
