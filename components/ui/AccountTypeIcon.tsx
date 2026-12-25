import { cn } from "@/lib/utils";

/**
 * Line drawings for the kinds of balance-sheet account. Asset and liability
 * accounts have no emoji of their own (only income and expense accounts do),
 * so the account lists draw one of these in the same box instead.
 *
 * Paths are 24x24, stroked, no fill.
 */
const PATHS = {
  bank: "M3 10h18M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 21h18M12 3l9 5H3z",
  card: "M3 6h18v12H3zM3 10h18M7 15h3",
  chart: "M3 17l6-6 4 4 8-8M15 7h6v6",
  cash: "M2 7h20v10H2zM12 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M6 12h.01M18 12h.01",
  loan: "M6 3h9l4 4v14H6zM15 3v4h4M9.5 17l6-6M10 11.5h.01M15 16.5h.01",
  wallet: "M3 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM3 7l12-3v3M16 13.5h.01",
} as const;

const SUBTYPE_PATHS: Record<string, string> = {
  bank: PATHS.bank,
  credit_card: PATHS.card,
  investment: PATHS.chart,
  cash: PATHS.cash,
  loan: PATHS.loan,
};

/**
 * The line drawing for an account, or null when its type gets none (only
 * asset and liability accounts do).
 */
export function accountTypeIconPath(account: { type: string; subtype: string | null }): string | null {
  if (account.type !== "asset" && account.type !== "liability") return null;
  return (account.subtype && SUBTYPE_PATHS[account.subtype]) || PATHS.wallet;
}

interface AccountTypeIconProps {
  account: { type: string; subtype: string | null };
  className?: string;
}

/**
 * The kind of a balance-sheet account as a gray line drawing, in the same
 * fixed-width box as `CategoryIcon` so the names beside both line up.
 *
 * `aria-hidden` for the same reason as `CategoryIcon`: the account name is
 * beside it, and the subtype is printed in words on the right of the row.
 */
export function AccountTypeIcon({ account, className }: AccountTypeIconProps) {
  const path = accountTypeIconPath(account);
  if (!path) return null;

  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex w-[1.35em] mr-1 shrink-0 justify-center align-[-0.15em] text-fg-tertiary select-none",
        className
      )}
    >
      <svg
        className="w-[1.05em] h-[1.05em]"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d={path} />
      </svg>
    </span>
  );
}
