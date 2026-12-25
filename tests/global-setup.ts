import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { resolve } from "node:path";
import type { TestProject } from "vitest/node";
import { runDirectory } from "./helpers/test-database";

function buildCoreWasm() {
  execFileSync(process.execPath, [resolve(import.meta.dirname, "../scripts/build-core-wasm.mjs")], {
    stdio: "inherit",
  });
}

/**
 * Before the run: builds the browser copy of the Rust core, which many tests
 * import through `lib/wasm-client.ts`. It runs here, not in an npm `pre`
 * script, so that `npx vitest` gets it too and no test runs on the core of
 * an earlier commit. The script starts no tool when the core did not change.
 *
 * Before each rerun of watch mode: the same build, so that a change to the
 * core (a rerun trigger in vitest.config.ts) reaches the tests. The build is
 * synchronous, so the projects' handlers never build at the same time.
 *
 * After the run: removes this run's database files.
 */
export default function setup(project: TestProject) {
  buildCoreWasm();
  project.onTestsRerun(() => buildCoreWasm());
  return () => {
    const runId = process.env.COUNTERPOISE_TEST_RUN_ID;
    if (runId) rmSync(runDirectory(runId), { recursive: true, force: true });
  };
}
