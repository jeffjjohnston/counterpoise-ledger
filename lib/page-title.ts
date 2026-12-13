/**
 * The parts of the document title. This module imports nothing: the login
 * page uses it, and that page must not bring the book code or the WASM core
 * into its chunk.
 */

/** The title that index.html has before a page sets its own. */
export const BASE_TITLE = "Counterpoise - Personal Finance";

const APP_NAME = "Counterpoise";

/**
 * The document title for a page. The part that is unique comes first, because
 * a browser tab cuts a long title at its end: "Checking | Household |
 * Counterpoise". Without a page name and a book name, it is the base title.
 */
export function pageTitle(pageName: string | null | undefined, bookName?: string | null): string {
  const parts = [pageName?.trim(), bookName?.trim(), APP_NAME].filter(Boolean);
  return parts.length > 1 ? parts.join(" | ") : BASE_TITLE;
}

let bookName: string | null = null;
const listeners = new Set<() => void>();

/** The name of the open book, or null outside a book and before the books list arrives. */
export function getTitleBookName(): string | null {
  return bookName;
}

/** The book layout calls this with the name of its book, and with null when it unmounts. */
export function setTitleBookName(name: string | null): void {
  if (name === bookName) return;
  bookName = name;
  for (const listener of listeners) listener();
}

export function subscribeTitleBookName(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
