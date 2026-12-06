import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen } from "@testing-library/react";

const location = vi.hoisted(() => ({
  reset: (() => {}) as (href: string) => void,
  replace: null as null | ((href: string) => void),
}));
vi.mock("@/lib/navigation", async () => {
  const nav = await import("@/tests/helpers/navigation");
  const memory = nav.memoryLocation("/b/1/transactions?accountId=4");
  location.reset = memory.reset;
  location.replace = memory.useRouter().replace;
  return nav.mockNavigation(memory);
});

import { useSearchParams } from "@/lib/navigation";
import { choiceParam, dateParam, idParam, keepQuery, useQueryUpdate } from "@/lib/url-state";

/** Shows the query and gives the update function to the test. */
function Probe({ take }: { take: (update: ReturnType<typeof useQueryUpdate>) => void }) {
  const update = useQueryUpdate();
  take(update);
  return <output>{useSearchParams().toString()}</output>;
}

describe("url-state", () => {
  beforeEach(() => {
    location.reset("/b/1/transactions?accountId=4");
  });

  it("sets and removes parameters, keeps the others, and applies two changes in one event", () => {
    let update: ReturnType<typeof useQueryUpdate> = () => {};
    render(<Probe take={(fn) => (update = fn)} />);
    act(() => {
      update({ startDate: "2026-01-01" });
      update({ endDate: "2026-01-31" });
    });
    expect(screen.getByRole("status")).toHaveTextContent(
      "accountId=4&startDate=2026-01-01&endDate=2026-01-31"
    );
    act(() => update({ startDate: null, endDate: "" }));
    expect(screen.getByRole("status")).toHaveTextContent(/^accountId=4$/);
    // The change replaces the entry and keeps the scroll position.
    expect(location.replace).toHaveBeenLastCalledWith("/b/1/transactions?accountId=4", { scroll: false });
  });

  it("reads only well-formed values", () => {
    const params = new URLSearchParams(
      "startDate=2026-02-30&endDate=2026-02-28&payeeId=12&bad=0x1&period=last_year&odd=yes"
    );
    expect(dateParam(params, "startDate")).toBe("");
    expect(dateParam(params, "endDate")).toBe("2026-02-28");
    expect(idParam(params, "payeeId")).toBe(12);
    expect(idParam(params, "bad")).toBeNull();
    expect(idParam(params, "missing")).toBeNull();
    expect(choiceParam(params, "period", ["this_year", "last_year"], "this_year")).toBe("last_year");
    expect(choiceParam(params, "odd", ["this_year", "last_year"], "this_year")).toBe("this_year");
    expect(keepQuery(params, ["payeeId", "endDate", "missing"])).toBe("payeeId=12&endDate=2026-02-28");
  });
});
