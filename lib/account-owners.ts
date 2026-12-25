/**
 * Account owner labels: whose account this is ("Michael", "Joint"). An owner is
 * a label only and changes no one's access. `owner` is null when none is set;
 * a sub-account with no owner shows the owner of its nearest ancestor that
 * has one, so an investment account's cash and any nested account follow it.
 */

/** How many owner colors the theme defines (`--owner-1` to `--owner-6`). */
export const OWNER_COLOR_COUNT = 6;

const OWNER_TEXT_CLASSES = [
  "text-owner-1",
  "text-owner-2",
  "text-owner-3",
  "text-owner-4",
  "text-owner-5",
  "text-owner-6",
] as const;

interface OwnedAccount {
  id: number;
  parentId: number | null;
  owner?: string | null;
}

/** Two spellings that differ only in letter case are one owner. */
function ownerKey(owner: string): string {
  return owner.trim().toLocaleLowerCase();
}

/**
 * The owner an account shows: its own, else that of its nearest ancestor
 * with one. Null when no account up the chain has one. A parent cycle stops
 * the walk instead of looping.
 */
export function resolveAccountOwner<T extends OwnedAccount>(
  account: T,
  byId: ReadonlyMap<number, T>
): string | null {
  const seen = new Set<number>();
  let current: T | undefined = account;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const owner = current.owner?.trim();
    if (owner) return owner;
    current = current.parentId === null ? undefined : byId.get(current.parentId);
  }
  return null;
}

/**
 * The owner names of a book, once each and sorted, for the form's
 * suggestions. The first spelling seen of a name wins.
 */
export function bookOwnerNames(accounts: readonly OwnedAccount[]): string[] {
  const names = new Map<string, string>();
  for (const account of accounts) {
    const owner = account.owner?.trim();
    if (owner && !names.has(ownerKey(owner))) names.set(ownerKey(owner), owner);
  }
  return [...names.values()].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" })
  );
}

/**
 * The text color class of an owner. Each name of the book gets the color of
 * its place in the sorted list of names, so one owner keeps one color on
 * every row, and the colors follow the same order on every page.
 */
export function ownerColorClass(owner: string, names: readonly string[]): string {
  const key = ownerKey(owner);
  const index = Math.max(
    0,
    names.findIndex((name) => ownerKey(name) === key)
  );
  return OWNER_TEXT_CLASSES[index % OWNER_COLOR_COUNT];
}
