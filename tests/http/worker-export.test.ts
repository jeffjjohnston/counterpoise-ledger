import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBook, resetTestDatabase, setupTestDatabase } from "../helpers/db-utils";
import { getExportsObject, onWorker, startHttpTestServer } from "../helpers/http-parity";
import { ledgerCli } from "../helpers/test-database";

const CRON_SECRET = "test-cron-secret";
/** A throwaway public key, as in the tests of `rust-api/server/src/age.rs`. */
const RECIPIENT = "age1qkjc96w7rx8fkxh9f566y8vyfrxdrcndvt5cydzu4pfpsgqtealsm0de7q";

// The scheduler's unit tests use a stub of the bucket. Only this suite runs
// the call that gives the dump to R2 (`put_bytes` in
// `rust-api/worker/src/object.rs`), on the local bucket of `wrangler dev`.
describe.runIf(onWorker)("Worker export into the bucket", () => {
  let stop: (() => Promise<void>) | undefined;
  let directory: string;
  beforeEach(async () => {
    directory = mkdtempSync(join(tmpdir(), "counterpoise-worker-export-"));
    await setupTestDatabase();
    await resetTestDatabase();
    await createBook({ name: "Exported" });
  });
  afterEach(async () => {
    await stop?.();
    stop = undefined;
    rmSync(directory, { recursive: true, force: true });
  });

  /** Runs the backup by hand, and gives its answer and the object it wrote. */
  async function runExport(settings: Record<string, string>) {
    let baseUrl: string;
    ({ baseUrl, stop } = await startHttpTestServer({ CRON_SECRET, ...settings }, { exports: true }));
    const response = await fetch(`${baseUrl}/api/cron/backup`, {
      headers: { authorization: `Bearer ${CRON_SECRET}` },
    });
    expect(response.status, await response.clone().text()).toBe(200);
    const answer = await response.json() as { name: string; bytes: number };
    const object = getExportsObject(answer.name);
    expect(object).not.toBeNull();
    expect(object!.length).toBe(answer.bytes);
    return { name: answer.name, object: object! };
  }

  it("stores a dump that loads into the same books", async () => {
    const { name, object } = await runExport({ BACKUP_AGE_RECIPIENT: "" });
    expect(name).toMatch(/^counterpoise-manual-\d{8}-\d{6}\.json$/);
    const file = join(directory, name);
    writeFileSync(file, object);
    const loaded = join(directory, "loaded.db");
    ledgerCli(["load", file], loaded);
    expect(ledgerCli(["list-books"], loaded)).toContain("Exported");
  }, 120_000);

  it("stores the encrypted dump whole", async () => {
    const { name, object } = await runExport({ BACKUP_AGE_RECIPIENT: RECIPIENT });
    expect(name).toMatch(/^counterpoise-manual-\d{8}-\d{6}\.json\.age$/);
    expect(object.subarray(0, 21).toString()).toBe("age-encryption.org/v1");
    expect(object.includes("Exported")).toBe(false);
  }, 120_000);
});
