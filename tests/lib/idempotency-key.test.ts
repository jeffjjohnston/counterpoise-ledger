// The register's create forms send these keys. The rules
// of the server are in rust-api/server/src/idempotency.rs: 1 to 255 visible
// ASCII characters, the same key with another body gets 422.
import { describe, expect, it } from "vitest";
import { DraftIdempotencyKey, newIdempotencyKey } from "@/lib/idempotency-key";

describe("newIdempotencyKey", () => {
  it("makes a key that the server accepts, and a new one each time", () => {
    const key = newIdempotencyKey();
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(newIdempotencyKey()).not.toBe(key);
  });
});

describe("DraftIdempotencyKey", () => {
  const body = { date: "2024-06-01", description: "Coffee", splits: [{ accountId: 3, amount: 500 }] };

  it("gives the same key for the same body, also as a new object", () => {
    const draft = new DraftIdempotencyKey();
    expect(draft.keyFor({ ...body })).toBe(draft.keyFor(structuredClone(body)));
  });

  it("gives a new key for a changed body", () => {
    const draft = new DraftIdempotencyKey();
    const first = draft.keyFor(body);
    expect(draft.keyFor({ ...body, description: "Tea" })).not.toBe(first);
  });

  it("gives a new key after clear(), also for the same body", () => {
    const draft = new DraftIdempotencyKey();
    const first = draft.keyFor(body);
    draft.clear();
    expect(draft.keyFor(body)).not.toBe(first);
  });
});
