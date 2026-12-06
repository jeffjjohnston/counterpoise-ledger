"use client";

import { useCallback, useRef } from "react";
import {
  ACCOUNT_TYPE_ORDER,
  buildAccountTree,
  flattenAccounts,
  flattenAccountTreeWithDepth,
} from "@/lib/wasm-client";
import type { AccountWithBalance } from "@/types";

/**
 * The accounts in the order of the register's sidebar, as j and k walk
 * them: the favorites by name (no investment cash account), then "All
 * Accounts" (null), then each expanded type, and in it each expanded
 * subtype, as the tree shows them.
 */
export function navigableAccountOrder(
  accounts: AccountWithBalance[],
  showInactive: boolean,
  expandedTypes: ReadonlySet<string>,
  expandedSubtypes: ReadonlySet<string>
): (number | null)[] {
  const flat = flattenAccounts(accounts);
  const filtered = flat.filter((a) => {
    if (!showInactive && !a.isActive) return false;
    return true;
  });

  const result: (number | null)[] = [];

  // 1. Favorites (sorted alphabetically, excluding investment cash)
  const favorites = filtered
    .filter((a) => a.isFavorite && !a.isInvestmentCash)
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const fav of favorites) {
    result.push(fav.id);
  }

  // 2. "All Accounts" (null)
  result.push(null);

  // 3. Accounts by type, respecting expanded state
  const grouped = filtered.reduce(
    (acc, account) => {
      if (!acc[account.type]) acc[account.type] = [];
      acc[account.type].push(account);
      return acc;
    },
    {} as Record<string, typeof filtered>
  );

  const sortedTypes = ACCOUNT_TYPE_ORDER.filter((t) => grouped[t]);
  for (const type of sortedTypes) {
    if (!expandedTypes.has(type)) continue;
    const typeAccounts = grouped[type];
    const treeAccounts = buildAccountTree(typeAccounts);
    const visibleRows = flattenAccountTreeWithDepth(treeAccounts).filter(
      ({ account }) => !account.isInvestmentCash
    );

    const shouldGroupBySubtype = visibleRows.some(({ account }) =>
      Boolean(account.subtype)
    );

    if (!shouldGroupBySubtype) {
      for (const { account } of visibleRows) {
        result.push(account.id);
      }
    } else {
      const accountsBySubtype = visibleRows.reduce(
        (acc, row) => {
          const subtype = row.account.subtype || "other";
          if (!acc[subtype]) acc[subtype] = [];
          acc[subtype].push(row);
          return acc;
        },
        {} as Record<string, typeof visibleRows>
      );

      for (const [subtype, rows] of Object.entries(accountsBySubtype)) {
        if (!expandedSubtypes.has(subtype)) continue;
        for (const { account } of rows) {
          result.push(account.id);
        }
      }
    }
  }

  return result;
}

/**
 * j and k on the register: the next and the previous account of `order`,
 * around the ends. `navigate` opens an account (null for all accounts).
 *
 * The position is kept while j and k walk, so an account that the list
 * holds two times (a favorite also shows in its type) does not stop the
 * walk at its first place. After a click in the sidebar, the position is
 * that of the selected account.
 */
export function useAccountKeyboardNav(
  order: (number | null)[],
  selectedAccountId: number | null,
  navigate: (id: number | null) => void
) {
  const position = useRef(-1);
  const current = useCallback(() => {
    const kept = position.current;
    if (kept >= 0 && kept < order.length && order[kept] === selectedAccountId) return kept;
    return order.indexOf(selectedAccountId);
  }, [order, selectedAccountId]);
  const go = useCallback(
    (index: number) => {
      position.current = index;
      navigate(order[index]);
    },
    [order, navigate]
  );
  const nextAccount = useCallback(() => {
    const index = current();
    go(index < order.length - 1 ? index + 1 : 0);
  }, [current, go, order.length]);
  const previousAccount = useCallback(() => {
    const index = current();
    go(index > 0 ? index - 1 : order.length - 1);
  }, [current, go, order.length]);
  return { nextAccount, previousAccount };
}
