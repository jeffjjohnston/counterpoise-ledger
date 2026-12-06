// scripts/restore-drill.sh on a dump file: it loads the dump into a scratch
// database and runs the ledger audit there. The bucket fetch runs against a
// stub of wrangler (RESTORE_DRILL_WRANGLER); the age decryption needs the age
// CLI and is not run here.
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rustBinary } from "../helpers/rust-binaries";

describe("restore drill", () => {
  let dir: string;
  const cli = rustBinary("ledger-cli");
  const run = (...args: string[]) =>
    spawnSync("bash", ["scripts/restore-drill.sh", ...args], { encoding: "utf8" });

  // A stub of `wrangler r2 object get <bucket>/<name> --remote --file <path>`:
  // it copies <name> from STUB_OBJECTS, fails as a network error for the name
  // in STUB_BROKEN, and answers as R2 does for a missing object otherwise.
  const STUB = `#!/usr/bin/env bash
name="\${4#*/}"; out="\$7"
if [[ "\$name" == "\${STUB_BROKEN:-}" ]]; then echo "fetch failed: socket hang up" >&2; exit 1; fi
if [[ -f "\$STUB_OBJECTS/\$name" ]]; then cp "\$STUB_OBJECTS/\$name" "\$out"; exit 0; fi
echo "✘ [ERROR] The specified key does not exist." >&2; exit 1
`;
  const fetchRun = (objects: Record<string, string>, extra: NodeJS.ProcessEnv, ...args: string[]) => {
    const bucket = mkdtempSync(join(dir, "bucket-"));
    for (const [name, source] of Object.entries(objects)) copyFileSync(source, join(bucket, name));
    return spawnSync("bash", ["scripts/restore-drill.sh", ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        AGE_IDENTITY_FILE: "",
        RESTORE_DRILL_WRANGLER: join(dir, "stub-wrangler.sh"),
        RESTORE_DRILL_TODAY: "2026-03-01",
        STUB_OBJECTS: bucket,
        ...extra,
      },
    });
  };

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "restore-drill-test-"));
    const env = { ...process.env, DATABASE_PATH: join(dir, "seed.db") };
    execFileSync(cli, ["seed", "--reset", "--today", "2025-12-31"], { env, stdio: "ignore" });
    execFileSync(cli, ["dump", join(dir, "good.json")], { env, stdio: "ignore" });
    // node:sqlite, not the sqlite3 CLI, which a CI runner may not have.
    const seeded = new DatabaseSync(join(dir, "seed.db"));
    seeded.exec("UPDATE transaction_splits SET amount = amount + 1 WHERE id = (SELECT MIN(id) FROM transaction_splits)");
    seeded.close();
    execFileSync(cli, ["dump", join(dir, "bad.json")], { env, stdio: "ignore" });
    writeFileSync(join(dir, "stub-wrangler.sh"), STUB);
    mkdirSync(join(dir, "keys"));
    writeFileSync(join(dir, "keys", "identity.txt"), "AGE-SECRET-KEY-1 (not read)\n");
  }, 120_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("passes on a dump that loads and audits clean", () => {
    const result = run(join(dir, "good.json"));
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Restore drill passed");
  }, 60_000);

  it("fails on a dump whose ledger does not balance, and names the transaction", () => {
    const result = run(join(dir, "bad.json"));
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/1 unbalanced: transaction \d+ \(book 1, off by 1 cents\)/);
    expect(result.stderr).toContain("Restore drill FAILED");
  }, 60_000);

  it("refuses an encrypted dump without the key", () => {
    const result = run(join(dir, "missing.json.age"));
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("is encrypted: pass --identity or set AGE_IDENTITY_FILE");
  });

  it("fetches the newest dump, and says when it is not today's", () => {
    const result = fetchRun({ "counterpoise-2026-02-28.json": join(dir, "good.json") }, {});
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Fetched counterpoise-2026-02-28.json");
    expect(result.stdout).toContain("has no dump of 2026-03-01; this is the dump of 2026-02-28");
    expect(result.stdout).toContain("Restore drill passed");
  }, 60_000);

  // Without this stop, a failed fetch of the newest (encrypted) dump lets the
  // drill take the plain dump of the day before and say "passed".
  it("stops on a fetch error that is not a missing object, and does not take an older dump", () => {
    const result = fetchRun(
      { "counterpoise-2026-03-01.json.age": join(dir, "good.json"), "counterpoise-2026-02-28.json": join(dir, "good.json") },
      { STUB_BROKEN: "counterpoise-2026-03-01.json.age" },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("The fetch of counterpoise-exports/counterpoise-2026-03-01.json.age failed");
    expect(result.stderr).toContain("socket hang up");
    expect(result.stdout).not.toContain("Fetched");
    expect(result.stdout).not.toContain("Restore drill passed");
  }, 60_000);

  it("fails when a key is given but the newest dump is not encrypted", () => {
    const result = fetchRun(
      { "counterpoise-2026-02-28.json": join(dir, "good.json") },
      { AGE_IDENTITY_FILE: join(dir, "keys", "identity.txt") },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("a key was given, but the newest dump, counterpoise-2026-02-28.json, is not encrypted");
    expect(result.stdout).not.toContain("Restore drill passed");
  }, 60_000);

  it("fails when no dump of the last three days is there", () => {
    const result = fetchRun({ "counterpoise-2026-02-26.json": join(dir, "good.json") }, {});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("No daily dump of the last three days in counterpoise-exports");
  }, 60_000);
});
