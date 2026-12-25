import { vi } from "vitest";

/**
 * Makes `AbortSignal.timeout(ms)` use the global `setTimeout`, so that
 * `vi.useFakeTimers()` controls it. Call it after `vi.useFakeTimers()`.
 *
 * The fake timers of Vitest do not replace `AbortSignal.timeout`: its timer
 * is internal to the runtime and runs on the real clock. Without this, a test
 * that moves the fake clock past a limit sees no abort.
 *
 * The signal aborts with a `TimeoutError` DOMException, as the real one does.
 * `vi.restoreAllMocks()` removes the replacement.
 */
export function timeoutOnFakeClock(): void {
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
    return controller.signal;
  });
}
