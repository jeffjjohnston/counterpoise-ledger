import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";

const route = vi.hoisted(() => ({ bookId: "1" }));
vi.mock("@/lib/navigation", async () =>
  (await import("@/tests/helpers/navigation")).mockNavigation({ useParams: () => ({ bookId: route.bookId }) })
);

import { BookAccountsProvider, useBookAccounts } from "@/components/BookAccountsProvider";
import { apiAccount, apiPayee } from "@/tests/helpers/api-fixtures";
import { usePayeeSearch } from "@/hooks/usePayeeSuggestions";

function json(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response;
}

function Names({ label }: { label: string }) {
  const { accounts, loading } = useBookAccounts();
  return <p data-testid={label}>{loading ? "loading" : accounts.map((a) => a.name).join(",")}</p>;
}

describe("BookAccountsProvider", () => {
  beforeEach(() => {
    route.bookId = "1";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => json([apiAccount({ id: Number(url.split("/")[3]), name: `Book ${url.split("/")[3]} account` })]))
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("reads the list once for all the pages of a book, and again for another book", async () => {
    const { rerender } = render(
      <BookAccountsProvider>
        <Names label="a" />
        <Names label="b" />
      </BookAccountsProvider>
    );
    await waitFor(() => expect(screen.getByTestId("a")).toHaveTextContent("Book 1 account"));
    expect(screen.getByTestId("b")).toHaveTextContent("Book 1 account");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith("/api/b/1/accounts?includeInactive=true", expect.anything());

    route.bookId = "2";
    rerender(
      <BookAccountsProvider>
        <Names label="a" />
        <Names label="b" />
      </BookAccountsProvider>
    );
    // The list of book 1 is not shown for book 2, also before the answer.
    expect(screen.getByTestId("a")).not.toHaveTextContent("Book 1");
    await waitFor(() => expect(screen.getByTestId("a")).toHaveTextContent("Book 2 account"));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("reads the list itself outside a provider", async () => {
    render(<Names label="bare" />);
    await waitFor(() => expect(screen.getByTestId("bare")).toHaveTextContent("Book 1 account"));
  });
});

describe("usePayeeSearch", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function Search({ name }: { name: string }) {
    const { suggestions, answered } = usePayeeSearch("1", name);
    return <p data-testid="search">{`${answered ?? "-"}:${suggestions.map((s) => s.name).join(",")}`}</p>;
  }

  it("asks once after the typing stops, and names the text that it answers", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const fetchMock = vi.fn(async (url: string) => json([apiPayee({ id: 1, name: decodeURIComponent(url.split("search=")[1].split("&")[0]) })]));
    vi.stubGlobal("fetch", fetchMock);
    const { rerender } = render(<Search name="Sh" />);
    rerender(<Search name="Sho" />);
    rerender(<Search name="Shop" />);
    expect(screen.getByTestId("search")).toHaveTextContent("-:");
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("search")).toHaveTextContent("Shop:Shop");

    rerender(<Search name=" " />);
    expect(screen.getByTestId("search")).toHaveTextContent(/^:$/);
  });
});
