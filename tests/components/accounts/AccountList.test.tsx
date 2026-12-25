import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { AccountList } from "@/components/accounts/AccountList";
import type { AccountWithBalance } from "@/types";

vi.mock("@/lib/navigation", async () =>
  (await import("@/tests/helpers/navigation")).mockNavigation()
);

describe("AccountList", () => {
  it("hides investment cash accounts and rolls cash into investment totals", () => {
    const investmentCashAccount: AccountWithBalance = {
      id: 2,
      bookId: 1,
      name: "Investment Cash",
      type: "asset",
      subtype: "cash",
      parentId: 1,
      isActive: true,
      isFavorite: false,
      isInvestmentCash: true,
      icon: null,
      balance: 2500,
      hasTransactions: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    const accounts: AccountWithBalance[] = [
      {
        id: 1,
        bookId: 1,
        name: "Investment",
        type: "asset",
        subtype: "investment",
        parentId: null,
        isActive: true,
        isFavorite: false,
        isInvestmentCash: false,
        icon: null,
        balance: 10000,
      hasTransactions: true,
        children: [investmentCashAccount],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      investmentCashAccount,
      {
        id: 3,
        bookId: 1,
        name: "Checking",
        type: "asset",
        subtype: "bank",
        parentId: null,
        isActive: true,
        isFavorite: false,
        isInvestmentCash: false,
        icon: null,
        balance: 3000,
      hasTransactions: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    render(
      <AccountList
        accounts={accounts}
        selectedAccountId={null}
        showInactive
      />
    );

    expect(screen.queryByText("Investment Cash")).not.toBeInTheDocument();
    expect(screen.getByText("$125.00")).toBeInTheDocument();
    expect(screen.getByText("Cash $25.00")).toBeInTheDocument();
  });

  it("indents child accounts beneath their parents", () => {
    const parentAccount: AccountWithBalance = {
      id: 10,
      bookId: 1,
      name: "Main Account",
      type: "asset",
      subtype: "bank",
      parentId: null,
      isActive: true,
      isFavorite: false,
      isInvestmentCash: false,
      icon: null,
      balance: 5000,
      hasTransactions: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    const childAccount: AccountWithBalance = {
      id: 11,
      bookId: 1,
      name: "Sub Account",
      type: "asset",
      subtype: "bank",
      parentId: 10,
      isActive: true,
      isFavorite: false,
      isInvestmentCash: false,
      icon: null,
      balance: 2000,
      hasTransactions: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    render(
      <AccountList
        accounts={[parentAccount, childAccount]}
        selectedAccountId={null}
        showInactive
      />
    );

    const parentLink = screen.getByText("Main Account").closest("a");
    const childLink = screen.getByText("Sub Account").closest("a");

    expect(parentLink).toBeInTheDocument();
    expect(childLink).toBeInTheDocument();

    const parentPadding = Number.parseFloat(
      parentLink?.style.paddingLeft || "0"
    );
    const childPadding = Number.parseFloat(
      childLink?.style.paddingLeft || "0"
    );

    expect(childPadding).toBeGreaterThan(parentPadding);
  });

  it("shows favorites above the All Accounts link", () => {
    const accounts: AccountWithBalance[] = [
      {
        id: 1,
        bookId: 1,
        name: "Favorite Checking",
        type: "asset",
        subtype: "bank",
        parentId: null,
        isActive: true,
        isFavorite: true,
        isInvestmentCash: false,
        icon: null,
        balance: 5000,
      hasTransactions: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: 2,
        bookId: 1,
        name: "Regular Savings",
        type: "asset",
        subtype: "bank",
        parentId: null,
        isActive: true,
        isFavorite: false,
        isInvestmentCash: false,
        icon: null,
        balance: 3000,
      hasTransactions: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    render(<AccountList accounts={accounts} selectedAccountId={null} showInactive />);

    const favoritesSection = screen.getByText("Favorites").closest("div");
    const favoriteLink = within(favoritesSection as HTMLElement)
      .getByText("Favorite Checking")
      .closest("a");
    const allAccountsLink = screen.getByText("All Accounts").closest("a");

    expect(screen.getByText("Favorites")).toBeInTheDocument();
    expect(favoriteLink).toBeInTheDocument();
    expect(allAccountsLink).toBeInTheDocument();
    expect(
      favoriteLink?.compareDocumentPosition(allAccountsLink as Node)
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("uses the provided basePath for account and all-accounts links", () => {
    const accounts: AccountWithBalance[] = [
      {
        id: 7,
        bookId: 1,
        name: "Checking",
        type: "asset",
        subtype: "bank",
        parentId: null,
        isActive: true,
        isFavorite: true,
        isInvestmentCash: false,
        icon: null,
        balance: 1000,
      hasTransactions: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    render(
      <AccountList
        accounts={accounts}
        selectedAccountId={null}
        showInactive
        basePath="/b/42/transactions"
      />
    );

    const accountLinks = screen.getAllByRole("link", { name: /Checking/ });
    const allAccountsLink = screen.getByText("All Accounts").closest("a");

    expect(accountLinks).toHaveLength(2);
    accountLinks.forEach((link) => {
      expect(link).toHaveAttribute("href", "/b/42/transactions?accountId=7");
    });
    expect(allAccountsLink).toHaveAttribute("href", "/b/42/transactions");
  });

  it("renders income accounts without an Other subtype bucket", () => {
    const accounts: AccountWithBalance[] = [
      {
        id: 9,
        bookId: 1,
        name: "Salary",
        type: "income",
        subtype: null,
        parentId: null,
        isActive: true,
        isFavorite: false,
        isInvestmentCash: false,
        icon: null,
        balance: -500000,
      hasTransactions: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    render(<AccountList accounts={accounts} selectedAccountId={null} showInactive />);

    const incomeButton = screen.getByText("Income").closest("button");
    expect(incomeButton).toBeInTheDocument();
    fireEvent.click(incomeButton as HTMLButtonElement);

    expect(screen.getByRole("link", { name: /Salary/ })).toBeInTheDocument();
    expect(screen.queryByText("Other")).not.toBeInTheDocument();
  });

  describe("owner labels", () => {
    const account = (overrides: Partial<AccountWithBalance>): AccountWithBalance => ({
      id: 1, bookId: 1, name: "Checking", type: "asset", subtype: "bank", parentId: null,
      isActive: true, isFavorite: false, isInvestmentCash: false, icon: null, owner: null,
      balance: 0, hasTransactions: true,
      createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
      ...overrides,
    });

    it("shows each account's owner under its name, and nothing for an account with none", () => {
      render(
        <AccountList
          accounts={[
            account({ id: 1, name: "Joint Checking", owner: "Joint" }),
            account({ id: 2, name: "Retirement", subtype: "investment", owner: "Sarah" }),
            account({ id: 3, name: "Health Savings", subtype: "investment" }),
            account({ id: 4, name: "Rewards Card", type: "liability", subtype: "credit_card", owner: "Sarah" }),
          ]}
          selectedAccountId={null}
        />
      );

      expect(screen.getByRole("link", { name: "Joint Checking, owner Joint$0.00" })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /^Retirement, owner Sarah\$/ })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /^Rewards Card, owner Sarah\$/ })).toBeInTheDocument();
      expect(within(screen.getByRole("link", { name: /^Health Savings/ })).queryByTestId("account-owner"))
        .not.toBeInTheDocument();
    });

    it("gives one owner one color on every row, whatever the letter case", () => {
      render(
        <AccountList
          accounts={[
            account({ id: 1, name: "Brokerage", owner: "Sarah" }),
            account({ id: 2, name: "Savings", owner: "sarah" }),
            account({ id: 3, name: "Checking", owner: "Michael" }),
          ]}
          selectedAccountId={null}
        />
      );
      const color = (name: string) =>
        within(screen.getByRole("link", { name: new RegExp(`^${name}`) }))
          .getByTestId("account-owner")
          .className.match(/text-owner-\d/)?.[0];
      expect(color("Brokerage")).toBe(color("Savings"));
      expect(color("Checking")).not.toBe(color("Brokerage"));
    });

    it("shows a parent's owner on a sub-account that has none", () => {
      const child = account({ id: 2, name: "Schwab:Bonds", parentId: 1, owner: null });
      render(
        <AccountList
          accounts={[account({ id: 1, name: "Schwab", owner: "Joint", children: [child] }), child]}
          selectedAccountId={null}
        />
      );
      expect(screen.getByRole("link", { name: /^Bonds, owner Joint\$/ })).toBeInTheDocument();
    });
  });
});
