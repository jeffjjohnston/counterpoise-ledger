import { ACCESS_REDIRECT, accessExpired, renewAccessSession } from "./access-session";
import { keepPrefetch, takePrefetch } from "./prefetch";

/**
 * The single client-side entry point for talking to this app's API.
 *
 * Script fetches (lib/plaid.ts) call EXTERNAL services
 * with their own auth and error shapes. They do not belong here and must not
 * be migrated to it.
 */

/** A non-ok response from our own API, carrying its `{ error }` message. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export type ApiInit = Omit<RequestInit, "body"> & { body?: unknown };

/** A JSON parse failure of a body, in every browser. */
function isParseFailure(e: unknown): boolean {
  return e instanceof SyntaxError || (e instanceof DOMException && e.name === "SyntaxError");
}

export async function apiFetch<T>(url: string, init: ApiInit = {}): Promise<T> {
  const { body, headers, ...rest } = init;

  // `headers` is typed HeadersInit, which is a plain Record, a Headers
  // instance, or a [string, string][] tuple array. Only the Record shape
  // survives an object spread — spreading a Headers instance yields `{}`
  // (it has no own enumerable properties) and spreading a tuple array
  // produces index-keyed garbage. Normalizing through the Headers
  // constructor handles all three shapes uniformly. The caller's
  // Content-Type — if they set one, in any of the three shapes — wins.
  let finalHeaders = headers;
  if (body !== undefined) {
    const merged = new Headers(headers);
    if (!merged.has("Content-Type")) merged.set("Content-Type", "application/json");
    finalHeaders = merged;
  }

  // DO NOT wrap this call in a try/catch that rethrows ApiError. A rejection
  // here is a network failure or an abort, and nine call sites across seven
  // files depend on `err.name === "AbortError"` (or "TimeoutError", from
  // AbortSignal.timeout) still matching. Wrapping it lets a cancelled request
  // be mistaken for a real answer, which silently serves stale data.
  const res = await fetch(url, {
    redirect: ACCESS_REDIRECT,
    ...rest,
    headers: finalHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  // Cloudflare Access answered: its token expired. The reload renews it.
  if (accessExpired(res)) {
    renewAccessSession();
    throw new ApiError("Your sign-in expired. Reload the page to continue.", 401);
  }

  // Routes used by this helper answer with JSON. The book's live updates use
  // a WebSocket directly and never pass through here. res.json() can
  // still reject, and only a genuine parse failure is tolerable here — a
  // 500 serving an HTML error page, or an empty body (a 204). Both reject
  // with a SyntaxError. Safari (WebKit) rejects with a DOMException named
  // "SyntaxError", not with a JavaScript SyntaxError: accept both.
  //
  // Everything else is a transport failure and MUST propagate: an abort or
  // timeout landing mid-body, or a connection dropped mid-stream. Swallowing
  // any of those makes apiFetch resolve with null on an ok response, and the
  // caller's success path then overwrites fresher data with nothing.
  // Allowlisting abort names instead would miss truncated bodies (those
  // reject with TypeError, not an abort-named error), and Firefox reports
  // an aborted body read itself as a TypeError rather than an AbortError.
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch (e) {
    if (!isParseFailure(e)) throw e;
  }

  if (!res.ok) {
    const message =
      payload &&
      typeof payload === "object" &&
      typeof (payload as { error?: unknown }).error === "string"
        ? (payload as { error: string }).error
        : `Request failed (${res.status})`;
    throw new ApiError(message, res.status);
  }

  return payload as T;
}

export function apiGet<T>(url: string, init?: ApiInit): Promise<T> {
  // A request that started before this caller's code loaded (lib/prefetch.ts).
  // Only a plain GET takes it: an init with headers or other options asks for
  // a request of its own. An aborted signal goes to fetch, which rejects.
  const { signal, ...options } = init ?? {};
  if (Object.keys(options).length === 0 && !signal?.aborted) {
    const kept = takePrefetch(url);
    if (kept) return abortable(kept as Promise<T>, signal ?? undefined);
  }
  return apiFetch<T>(url, { ...init, method: "GET" });
}

/**
 * Starts a GET of `url` now, for the first `apiGet` of the same URL. The
 * request has no signal: the caller that takes it can stop its wait, but not
 * the request.
 */
export function apiPrefetch(url: string): void {
  keepPrefetch(url, apiFetch(url, { method: "GET" }));
}

/**
 * `promise`, but it rejects with the reason of `signal` when that aborts
 * first, as a fetch with the signal does. The callers that check
 * `err.name === "AbortError"` thus see the same error.
 */
function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

export function apiPost<T>(url: string, body?: unknown, init?: ApiInit): Promise<T> {
  return apiFetch<T>(url, { ...init, method: "POST", body });
}

export function apiPut<T>(url: string, body?: unknown, init?: ApiInit): Promise<T> {
  return apiFetch<T>(url, { ...init, method: "PUT", body });
}

export function apiDelete<T>(url: string, init?: ApiInit): Promise<T> {
  return apiFetch<T>(url, { ...init, method: "DELETE" });
}

/**
 * Choose what to show a user for a failed request.
 *
 * - ApiError: our own API explained itself — show the server's words.
 * - TypeError: fetch itself rejected, i.e. the request never completed.
 *   The browser's raw text ("Failed to fetch") is not something to show a
 *   user, and it means something specific and actionable.
 * - Anything else: the caller's fallback.
 */
export function toMessage(e: unknown, fallback: string): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof TypeError) return "Network error — check your connection.";
  return fallback;
}
