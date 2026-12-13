/**
 * The `Idempotency-Key` of a create (guides/api-contract.md, rule 11).
 *
 * The server runs a POST once per key. When the response of a create is
 * lost, the client does not know if the row exists. It sends the same body
 * again with the same key, and the server gives the first answer and makes
 * no second row. The same key with another body gets 422, so a changed body
 * needs a new key.
 */

/** A new random key: 32 hex digits. */
export function newIdempotencyKey(): string {
  // crypto.randomUUID needs a secure context. An install on a local network
  // can serve the app over plain HTTP, where getRandomValues still works.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The key of one draft: a form entry that is not saved yet.
 *
 * `keyFor(body)` gives the key to send with the body. A second submission of
 * the same body gets the same key, so a retry after a lost response cannot
 * make a second row. A changed body gets a new key. Call `clear()` when the
 * draft ends (it is saved, or the user discards it) and when the user changes
 * the entry after a failed save: the next entry is a new draft and gets a new
 * key, also when its contents are the same. Only a submit with no change
 * between is a retry.
 */
export class DraftIdempotencyKey {
  private sent: { key: string; body: string } | null = null;

  keyFor(body: unknown): string {
    // apiFetch sends JSON.stringify(body), and the server compares the bytes.
    const text = JSON.stringify(body);
    if (this.sent?.body !== text) this.sent = { key: newIdempotencyKey(), body: text };
    return this.sent.key;
  }

  clear(): void {
    this.sent = null;
  }
}
