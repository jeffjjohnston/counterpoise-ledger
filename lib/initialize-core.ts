/// <reference types="vite/client" />
import init, { initSync } from "@/lib/wasm/generated/ledger_core";

let ready: Promise<unknown> | undefined;

// Start streaming alongside the book layout. Share the actual initialization
// promise: WebKit can fetch a preload link and the generated URL separately.
export function initializeCore() {
  return ready ??= loadCore();
}

async function loadCore() {
  if (import.meta.env.MODE === "test") {
    // Node and jsdom have no asset server.
    const { CORE_WASM_BASE64 } = await import("@/lib/wasm/generated/core-bytes");
    return initSync({ module: Uint8Array.from(atob(CORE_WASM_BASE64), c => c.charCodeAt(0)) });
  }
  return init();
}
