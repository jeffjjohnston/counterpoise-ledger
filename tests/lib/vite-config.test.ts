import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isCoreWasmInput, rustApiTarget } from "@/vite.config";

// The dev proxy target. A developer who sets RUST_API_URL in .env.local, for
// example for a worktree on another port, must reach that server and not
// another checkout's server on the default port.

describe("rustApiTarget", () => {
  let dir: string;
  const shell = process.env.RUST_API_URL;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "vite-env-"));
    delete process.env.RUST_API_URL;
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    if (shell === undefined) delete process.env.RUST_API_URL;
    else process.env.RUST_API_URL = shell;
  });

  it("uses the default port when nothing sets it", () => {
    expect(rustApiTarget("development", dir)).toBe("http://127.0.0.1:4000");
  });

  it("reads RUST_API_URL from .env.local", () => {
    writeFileSync(join(dir, ".env.local"), "RUST_API_URL=http://127.0.0.1:4555\n");
    expect(rustApiTarget("development", dir)).toBe("http://127.0.0.1:4555");
  });

  it("lets a shell variable win over the file", () => {
    writeFileSync(join(dir, ".env.local"), "RUST_API_URL=http://127.0.0.1:4555\n");
    process.env.RUST_API_URL = "http://127.0.0.1:4666";
    expect(rustApiTarget("development", dir)).toBe("http://127.0.0.1:4666");
  });
});

// The dev server builds the browser core again when one of its inputs
// changes. The list must match what scripts/build-core-wasm.mjs hashes.
describe("isCoreWasmInput", () => {
  const root = "/repo";

  it.each([
    "/repo/rust-api/core/src/accounting.rs",
    "/repo/rust-api/core/src/deep/more.rs",
    "/repo/rust-api/core/Cargo.toml",
    "/repo/rust-api/Cargo.toml",
    "/repo/rust-api/Cargo.lock",
  ])("rebuilds for %s", (file) => {
    expect(isCoreWasmInput(file, root)).toBe(true);
  });

  it.each([
    "/repo/rust-api/server/src/main.rs",
    "/repo/rust-api/core/src-old/lib.rs",
    "/repo/rust-api/target/release/ledger_core.wasm",
    "/repo/lib/wasm/generated/ledger_core_bg.wasm",
    "/repo/app/page.tsx",
  ])("ignores %s", (file) => {
    expect(isCoreWasmInput(file, root)).toBe(false);
  });
});
