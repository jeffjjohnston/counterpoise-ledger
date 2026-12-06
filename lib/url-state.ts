"use client";

import { useCallback, useEffect, useRef } from "react";
import { usePathname, useRouter, useSearchParams, type SearchParams } from "@/lib/navigation";
import { isValidDateString } from "@/lib/wasm-client";

/**
 * Page state that belongs in the URL: a register filter, a report period. A
 * reload, Back and Forward, and a copied link then keep it. Read the value
 * from `useSearchParams()` with the parsers below; change it with the function
 * that this hook gives. The change replaces the history entry and keeps the
 * scroll position, as a filter control should.
 *
 * `null` or `""` removes a parameter. Two changes in one event both apply.
 */
export function useQueryUpdate(): (changes: Record<string, string | null>) => void {
  const router = useRouter();
  const pathname = usePathname();
  const query = useSearchParams().toString();
  const latest = useRef({ router, pathname, query });
  useEffect(() => {
    latest.current = { router, pathname, query };
  }, [router, pathname, query]);

  return useCallback((changes) => {
    const current = latest.current;
    const params = new URLSearchParams(current.query);
    for (const [name, value] of Object.entries(changes)) {
      if (value === null || value === "") params.delete(name);
      else params.set(name, value);
    }
    const next = params.toString();
    if (next === current.query) return;
    latest.current = { ...current, query: next };
    current.router.replace(next ? `${current.pathname}?${next}` : current.pathname, { scroll: false });
  }, []);
}

/** A `YYYY-MM-DD` parameter, or "" when it is missing or not a date. */
export function dateParam(params: SearchParams, name: string): string {
  const value = params.get(name) ?? "";
  return isValidDateString(value) ? value : "";
}

/** A positive integer parameter (an ID), or null. */
export function idParam(params: SearchParams, name: string): number | null {
  const value = params.get(name);
  if (value === null || !/^[1-9]\d{0,9}$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

/** One of `allowed`, or `fallback`. */
export function choiceParam<T extends string>(
  params: SearchParams,
  name: string,
  allowed: readonly T[],
  fallback: T
): T {
  const value = params.get(name);
  return value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

/** The query text of only `names`, for a link that must keep them ("" when none is set). */
export function keepQuery(params: SearchParams, names: readonly string[]): string {
  const kept = new URLSearchParams();
  for (const name of names) {
    const value = params.get(name);
    if (value !== null) kept.set(name, value);
  }
  return kept.toString();
}
