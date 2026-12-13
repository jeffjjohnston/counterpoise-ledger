import { afterEach, describe, expect, it, vi } from "vitest";
import { dropPrefetch, hasPrefetch, keepPrefetch, PREFETCH_TTL_MS, takePrefetch } from "@/lib/prefetch";
import { apiGet, apiPrefetch } from "@/lib/api-client";

const jsonResponse = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

afterEach(() => {
  dropPrefetch();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the prefetch store", () => {
  it("gives a kept promise one time", async () => {
    const promise = Promise.resolve({ id: 1 });
    keepPrefetch("/api/x", promise);
    expect(takePrefetch("/api/x")).toBe(promise);
    expect(takePrefetch("/api/x")).toBeUndefined();
  });

  it("keeps a promise for its own URL only", () => {
    keepPrefetch("/api/x?a=1", Promise.resolve(1));
    expect(takePrefetch("/api/x")).toBeUndefined();
    expect(hasPrefetch("/api/x?a=1")).toBe(true);
  });

  it("drops a promise that nobody took in time", () => {
    vi.useFakeTimers();
    keepPrefetch("/api/x", Promise.resolve(1));
    vi.advanceTimersByTime(PREFETCH_TTL_MS - 1);
    expect(hasPrefetch("/api/x")).toBe(true);
    vi.advanceTimersByTime(1);
    expect(takePrefetch("/api/x")).toBeUndefined();
  });

  it("drops a request that failed, so that the caller makes its own", async () => {
    keepPrefetch("/api/x", Promise.reject(new Error("offline")));
    await Promise.resolve();
    await Promise.resolve();
    expect(takePrefetch("/api/x")).toBeUndefined();
  });

  it("does not let the timer of a replaced request drop the new one", () => {
    vi.useFakeTimers();
    keepPrefetch("/api/x", Promise.resolve(1));
    vi.advanceTimersByTime(PREFETCH_TTL_MS - 1);
    const second = Promise.resolve(2);
    keepPrefetch("/api/x", second);
    vi.advanceTimersByTime(1);
    expect(takePrefetch("/api/x")).toBe(second);
  });
});

describe("apiGet with a request that started early", () => {
  it("uses the early request, then asks the server again", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ id: 7 }));
    vi.stubGlobal("fetch", fetchMock);
    apiPrefetch("/api/x");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "GET" });
    await expect(apiGet("/api/x", { signal: new AbortController().signal })).resolves.toEqual({ id: 7 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await apiGet("/api/x");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("makes its own request when the init has more than a signal", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({}));
    vi.stubGlobal("fetch", fetchMock);
    apiPrefetch("/api/x");
    await apiGet("/api/x", { headers: { "X-Test": "1" } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(hasPrefetch("/api/x")).toBe(true);
  });

  it("rejects with the abort reason when the caller's signal aborts first", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    apiPrefetch("/api/x");
    const controller = new AbortController();
    const result = apiGet("/api/x", { signal: controller.signal }).catch((e: unknown) => e);
    controller.abort();
    const error = (await result) as Error;
    expect(error.name).toBe("AbortError");
    expect(error).toBe(controller.signal.reason);
  });

  it("leaves the early request for the next caller when the signal is already aborted", async () => {
    const abortError = Object.assign(new Error("aborted"), { name: "AbortError" });
    const fetchMock = vi.fn((_url: string, init?: RequestInit) =>
      init?.signal?.aborted ? Promise.reject(abortError) : Promise.resolve(jsonResponse({ id: 1 })));
    vi.stubGlobal("fetch", fetchMock);
    apiPrefetch("/api/x");
    const controller = new AbortController();
    controller.abort();
    await expect(apiGet("/api/x", { signal: controller.signal })).rejects.toBe(abortError);
    expect(hasPrefetch("/api/x")).toBe(true);
  });

  it("gives the error of an early request that fails after the caller took it", async () => {
    let fail: (e: Error) => void = () => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((_, reject) => { fail = reject; })));
    apiPrefetch("/api/x");
    const result = apiGet("/api/x").catch((e: unknown) => e);
    const error = new TypeError("Failed to fetch");
    fail(error);
    expect(await result).toBe(error);
  });
});
