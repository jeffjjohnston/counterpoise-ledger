import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { build } from "vite";

describe("client build assets", () => {
  const outDir = mkdtempSync(join(tmpdir(), "cp-client-build-"));
  afterAll(() => rmSync(outDir, { recursive: true, force: true }));

  it("emits one hashed WASM binary for streaming", async () => {
    await build({ logLevel: "silent", build: { outDir, emptyOutDir: true } });
    const assets = readdirSync(join(outDir, "assets"));
    expect(assets.filter((name) => name.endsWith(".wasm"))).toEqual([expect.stringMatching(/^ledger_core_bg-.+\.wasm$/)]);
    expect(assets.some((name) => /^wasm-client-.*\.js$/.test(name))).toBe(true);
  }, 120_000);
});
