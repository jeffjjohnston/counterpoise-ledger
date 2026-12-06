"use client";

/** A book that a credential can be limited to. */
export type LimitBook = { id: number; name: string };

/**
 * The limits of an API key or an MCP connection: `bookIds` null for every
 * book of the user, and `readOnly` true when it may only read. The server
 * checks them on each request (rust-api/server/src/credential_limits.rs).
 */
export type CredentialLimits = { bookIds: number[] | null; readOnly: boolean };

export const NO_LIMITS: CredentialLimits = { bookIds: null, readOnly: false };

/** The error to show before a submit, or null when the limits are valid. */
export function limitsError(limits: CredentialLimits): string | null {
  return limits.bookIds !== null && limits.bookIds.length === 0 ? "Choose at least one book" : null;
}

/**
 * The fields of the limits: all books or a chosen list, and read-only. The
 * key form and the consent page use it.
 */
export function CredentialLimitsFields({
  books,
  value,
  onChange,
  idPrefix,
  disabled = false,
}: {
  books: LimitBook[];
  value: CredentialLimits;
  onChange: (value: CredentialLimits) => void;
  idPrefix: string;
  disabled?: boolean;
}) {
  const chosen = value.bookIds;
  const toggleBook = (id: number, on: boolean) => {
    const current = chosen ?? [];
    onChange({ ...value, bookIds: on ? [...current, id] : current.filter((book) => book !== id) });
  };

  return (
    <fieldset className="space-y-2 text-sm text-fg" disabled={disabled}>
      <legend className="text-sm font-medium text-fg-secondary mb-1">Access</legend>
      <label className="flex items-center gap-2">
        <input
          type="radio"
          name={`${idPrefix}-books`}
          checked={chosen === null}
          onChange={() => onChange({ ...value, bookIds: null })}
        />
        All my books, also books I get later
      </label>
      <label className="flex items-center gap-2">
        <input
          type="radio"
          name={`${idPrefix}-books`}
          checked={chosen !== null}
          onChange={() => onChange({ ...value, bookIds: chosen ?? [] })}
        />
        Only these books
      </label>
      {chosen !== null && (
        <div className="ml-6 space-y-1" role="group" aria-label="Books">
          {books.map((book) => (
            <label key={book.id} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={chosen.includes(book.id)}
                onChange={(e) => toggleBook(book.id, e.target.checked)}
              />
              {book.name}
            </label>
          ))}
        </div>
      )}
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={value.readOnly}
          onChange={(e) => onChange({ ...value, readOnly: e.target.checked })}
        />
        Read only (cannot change data)
      </label>
    </fieldset>
  );
}

/** A short text of the limits, for a list of keys. */
export function describeLimits(
  bookIds: number[] | null,
  readOnly: boolean,
  books: LimitBook[]
): string {
  const where =
    bookIds === null
      ? "All books"
      : bookIds.map((id) => books.find((book) => book.id === id)?.name ?? `Book ${id}`).join(", ");
  return readOnly ? `${where}, read only` : where;
}
