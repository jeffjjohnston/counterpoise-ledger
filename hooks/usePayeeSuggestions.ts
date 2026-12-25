"use client";

import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api-client";
import type { ResponseOf } from "@/types/openapi";

export type PayeeSuggestion = { id: number; name: string };

/** The wait after the last key before the search runs. */
export const PAYEE_SEARCH_DELAY_MS = 150;

/**
 * The payees whose names match what the user typed in a payee field, for
 * its list: at most 8, ranked by the server. The search waits
 * `PAYEE_SEARCH_DELAY_MS` after the last key, and a newer search cancels an
 * older one, so the list never shows the answer to an earlier text. An empty
 * field gives no suggestions. A failed search keeps the list that is shown.
 */
export function usePayeeSuggestions(bookId: string | number, payeeName: string): PayeeSuggestion[] {
  return usePayeeSearch(bookId, payeeName).suggestions;
}

/**
 * [`usePayeeSuggestions`], with the text that the list answers: `answered`
 * is null until the first answer for a non-empty text. A form that takes a
 * payee ID from the list must wait for the answer to the text it shows.
 */
export function usePayeeSearch(
  bookId: string | number,
  payeeName: string
): { suggestions: PayeeSuggestion[]; answered: string | null } {
  const [result, setResult] = useState<{ suggestions: PayeeSuggestion[]; answered: string | null }>({
    suggestions: [],
    answered: null,
  });
  const query = payeeName.trim();

  useEffect(() => {
    if (!query) {
      setResult({ suggestions: [], answered: "" });
      return;
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      apiGet<ResponseOf<"listPayees">>(`/api/b/${bookId}/payees?search=${encodeURIComponent(query)}&limit=8`, {
        signal: controller.signal,
      })
        .then((data) =>
          setResult({ suggestions: Array.isArray(data) ? (data as PayeeSuggestion[]) : [], answered: query })
        )
        .catch((error: unknown) => {
          // The controller's own signal is the authoritative answer to "was
          // this cancelled?". Name matching alone misses a Firefox abort and
          // a body truncated mid-stream, both of which reject with TypeError.
          if (controller.signal.aborted) return;
          if (error instanceof DOMException && error.name === "AbortError") return;
          console.error("Failed to fetch payee suggestions", error);
        });
    }, PAYEE_SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timeout);
      controller.abort();
    };
  }, [bookId, query]);

  return result;
}
