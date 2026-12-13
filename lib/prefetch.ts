/**
 * GET requests that start before the code that reads them has loaded.
 *
 * On a cold load, the book layout chunk brings the WASM core, and no page
 * code runs before it arrives. The route loader in `client/prefetch.ts`
 * starts the first requests of the page at once and keeps each promise here.
 * `apiGet` then gives a kept promise to the first caller that asks for the
 * same URL. The hooks and providers do not change.
 *
 * A kept answer is given one time, and only for a short time. The next
 * request for the URL goes to the server.
 *
 * This module has no imports: it is part of the main chunk.
 */

/** How long a request stays available after its start. */
export const PREFETCH_TTL_MS = 30_000;

type Kept = { promise: Promise<unknown>; timer: ReturnType<typeof setTimeout> };
const kept = new Map<string, Kept>();

/** Keeps `promise` as the answer to the next GET of `url`. */
export function keepPrefetch(url: string, promise: Promise<unknown>): void {
  dropPrefetch(url);
  const entry: Kept = { promise, timer: setTimeout(() => drop(url, entry), PREFETCH_TTL_MS) };
  kept.set(url, entry);
  // A request that failed is not kept: the caller then makes its own. The
  // handler also prevents an unhandled rejection when no caller takes it.
  promise.catch(() => drop(url, entry));
}

/** The kept promise for `url`, which is then no longer kept. */
export function takePrefetch(url: string): Promise<unknown> | undefined {
  const entry = kept.get(url);
  if (!entry) return undefined;
  drop(url, entry);
  return entry.promise;
}

/** True while a request for `url` is kept. */
export function hasPrefetch(url: string): boolean {
  return kept.has(url);
}

/** Removes the kept request for `url`, or all of them. For tests also. */
export function dropPrefetch(url?: string): void {
  for (const [key, entry] of kept) {
    if (url === undefined || key === url) drop(key, entry);
  }
}

function drop(url: string, entry: Kept): void {
  clearTimeout(entry.timer);
  if (kept.get(url) === entry) kept.delete(url);
}
