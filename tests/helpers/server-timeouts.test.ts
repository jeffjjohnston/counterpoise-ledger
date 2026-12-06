import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { SERVER_START_TIMEOUT, SERVER_TEST_TIMEOUT } from "./server-timeouts";

/**
 * A test or hook that starts a test server needs a time budget longer than
 * the start timeout (`SERVER_TEST_TIMEOUT` in `server-timeouts.ts`).
 * With the default `testTimeout` of 30 s, a slow `wrangler dev` start in CI
 * stopped a test with a bare TestTimeoutError, and the server output
 * that tells why was lost.
 */
const root = process.cwd();

function sources(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith(".test.ts") ? [path] : [];
  });
}

const START = /\bstartHttpTestServer(On)?\(/;
const BLOCK = /^(\s*)(it|test|beforeAll|beforeEach)\b[^(]*\(/;

/** Each `it`, `test` or hook block that starts a server, with the timeout it gives. */
function blocks(path: string): { at: string; timeout: string | undefined }[] {
  const lines = readFileSync(path, "utf8").split("\n");
  const found: { at: string; timeout: string | undefined }[] = [];
  lines.forEach((line, index) => {
    const match = BLOCK.exec(line);
    if (!match) return;
    const indent = match[1];
    let end = index;
    let starts = START.test(line);
    // A block that is all on one line ends on that line.
    if (!/\)\s*;?\s*$/.test(line) || /\{\s*$/.test(line)) {
      for (end = index + 1; end < lines.length; end++) {
        if (lines[end].startsWith(`${indent}}`)) break;
        if (START.test(lines[end])) starts = true;
      }
    }
    if (!starts) return;
    const timeout = /^\s*\},\s*([\w.]+)\s*\);/.exec(lines[end] ?? "")?.[1];
    found.push({ at: `${relative(root, path)}:${index + 1}`, timeout });
  });
  return found;
}

describe("time budget of a test that starts a server", () => {
  const found = ["tests/http", "tests/mcp"].flatMap((directory) => sources(join(root, directory))).flatMap(blocks);

  it("finds the blocks that start a server", () => {
    expect(found.length).toBeGreaterThan(50);
    expect(found.some(({ at }) => at.startsWith("tests/http/auth.test.ts:"))).toBe(true);
  });

  it("leaves time for the test after the start timeout", () => {
    expect(SERVER_TEST_TIMEOUT).toBeGreaterThanOrEqual(SERVER_START_TIMEOUT + 30_000);
  });

  it("gives each block SERVER_TEST_TIMEOUT or more", () => {
    const short = found.filter(({ timeout }) => {
      if (timeout === "SERVER_TEST_TIMEOUT") return false;
      const value = Number(timeout?.replaceAll("_", ""));
      return !(value >= SERVER_TEST_TIMEOUT);
    });
    expect(short.map(({ at, timeout }) => `${at} (${timeout ?? "no timeout"})`)).toEqual([]);
  });
});
