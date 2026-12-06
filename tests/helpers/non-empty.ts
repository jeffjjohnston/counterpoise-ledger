/**
 * Give a table to `it.each`, `test.each` or `describe.each` only through this
 * function when the table is not an array literal at the call.
 *
 * An empty table registers no case. Vitest shows no warning for this, and the
 * file stays green, so a guard that reads a list from the tree (a directory, a
 * manifest, a filter of either) stops checking without a signal when that list
 * becomes empty. This function throws when the file collects its tests, so the
 * file fails and the message names the cause.
 */
export function nonEmpty<T extends readonly unknown[]>(table: T, name = "the table"): T {
  if (table.length === 0) {
    throw new Error(
      `${name} is empty, so .each registers no case and the guard checks nothing`
    );
  }
  return table;
}
