import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { setupTestDatabase } from "../helpers/db-utils";
import { onWorker, startHttpTestServer } from "../helpers/http-parity";
import { script } from "../helpers/sql";
import { workerDatabasePath } from "../helpers/test-database";

/** Reads the object's file on a read-only connection of the test's own. */
function read<T>(sql: string): T | undefined {
  const database = new DatabaseSync(workerDatabasePath(), { readOnly: true });
  try {
    return database.prepare(sql).get() as T | undefined;
  } finally {
    database.close();
  }
}

/**
 * The alarms that workerd holds for the object. workerd keeps an alarm as a
 * row of `_cf_METADATA` in the object's own file, and makes the table at the
 * first alarm.
 */
function alarms(): number {
  const database = new DatabaseSync(workerDatabasePath(), { readOnly: true });
  try {
    const table = database
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_cf_METADATA'")
      .get();
    if (!table) return 0;
    const row = database.prepare("SELECT count(*) AS alarms FROM _cf_METADATA").get();
    return Number(row?.alarms);
  } finally {
    database.close();
  }
}

// The tests write to the object's file on a connection of their own. workerd
// does not wait for a lock, so an alarm that writes during a test's write
// fails with SQLITE_BUSY and logs an uncaught error. The requests of a test
// and its writes never overlap, but an alarm runs when a job is due. Thus the
// test Worker runs with no alarm, as the native test server runs with no
// scheduler.
describe.runIf(onWorker)("Worker alarm in the tests", () => {
  let stop: (() => Promise<void>) | undefined;
  afterEach(async () => {
    await stop?.();
    stop = undefined;
  });

  it("sets no alarm, so that no job writes during a test", async () => {
    await setupTestDatabase();
    ({ stop } = await startHttpTestServer());
    expect(alarms()).toBe(0);
  }, 120_000);

  it("sets the alarm when the scheduler is not off", async () => {
    await setupTestDatabase();
    ({ stop } = await startHttpTestServer({ COUNTERPOISE_SCHEDULER: "on" }));
    expect(alarms()).toBe(1);
  }, 120_000);

  // A dump holds no sqlite_stat1, so an object loaded from one had no
  // planner statistics until a job made them. This is
  // the proof that the object allows `PRAGMA optimize=0x10002` and the reads
  // of sqlite_schema and sqlite_stat1: native SQLite cannot show it.
  it("runs a requested prune, which gives the object its planner statistics", async () => {
    await setupTestDatabase();
    await script(`
      DELETE FROM job_runs WHERE job = 'prune';
      INSERT INTO job_requests (job, requested_at)
      VALUES ('prune', strftime('%Y-%m-%d %H:%M:%f', 'now'))
      ON CONFLICT (job) DO NOTHING;
    `);
    ({ stop } = await startHttpTestServer({ COUNTERPOISE_SCHEDULER: "on" }));

    let run: { last_ok_at: string | null; detail: string | null } | undefined;
    for (let waited = 0; waited < 60_000 && !run; waited += 250) {
      run = read("SELECT last_ok_at, detail FROM job_runs WHERE job = 'prune'");
      if (!run) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    expect(run?.last_ok_at, run?.detail ?? "the prune did not run").not.toBeNull();
    const rows = Number(read<{ rows: number }>("SELECT count(*) AS rows FROM sqlite_stat1")?.rows);
    expect(rows).toBeGreaterThan(0);
    expect(run?.detail).toMatch(new RegExp(`^planner statistics: \\d+ rows before, ${rows} after$`));
  }, 120_000);
});
