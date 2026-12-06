/**
 * The time limits of a test server start. This module has no imports, so
 * that the static test `tests/helpers/server-timeouts.test.ts` can read the
 * values without the database helpers.
 *
 * Measured on 2026-12-06 with the Worker HTTP suite, a start of the test
 * Worker (`wrangler dev`, from the spawn to the first answer of 200) took
 * 1.3 s to 6.2 s (median 2.3 s, 264 starts) on an idle machine, and 1.9 s to
 * 7.8 s (median 3.1 s, 88 starts) with each core busy. A native server starts
 * in less than 1 s. A start that waits for the npm registry can take much
 * longer: see `wranglerEnv` in `tests/helpers/http-parity.ts`.
 */

/**
 * The longest time that `startHttpTestServer` waits for a test server, for
 * all its attempts together. After it, the start fails with a message that
 * names the server and shows its output.
 */
export const SERVER_START_TIMEOUT = 90_000;

/**
 * The time budget of a test or hook that starts a server. It is longer than
 * `SERVER_START_TIMEOUT`, so that a slow start fails with the server's output
 * and not with a bare TestTimeoutError, and it leaves 30 s for the test
 * itself. The `testTimeout` of `vitest.config.ts` (30 s) is too short for a
 * slow Worker start on a busy CI runner. Give it as the timeout argument:
 * `it("...", async () => { ... }, SERVER_TEST_TIMEOUT)`.
 */
export const SERVER_TEST_TIMEOUT = 120_000;
