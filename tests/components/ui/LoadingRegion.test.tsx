import { describe, it, expect, vi, afterEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { LoadingRegion, LOADING_ANNOUNCE_DELAY_MS } from "@/components/ui/LoadingRegion";
import { Skeleton } from "@/components/ui/Skeleton";

afterEach(() => {
  vi.useRealTimers();
});

describe("LoadingRegion", () => {
  it("renders the status empty, then says what loads", async () => {
    vi.useFakeTimers();
    render(
      <LoadingRegion label="Loading accounts">
        <Skeleton />
      </LoadingRegion>
    );
    // A live region reads a change: text that arrives with the element is
    // not read, so the status is in the page, empty, first.
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("");
    await act(() => vi.advanceTimersByTimeAsync(LOADING_ANNOUNCE_DELAY_MS));
    expect(status).toHaveTextContent("Loading accounts");
  });

  it("makes the placeholder busy, inert and hidden from assistive technology", () => {
    render(
      <LoadingRegion label="Loading payees" className="space-y-4" data-testid="region">
        <Skeleton />
      </LoadingRegion>
    );
    const region = screen.getByTestId("region");
    expect(region).toHaveAttribute("aria-busy", "true");
    expect(region).toHaveAttribute("aria-hidden", "true");
    expect(region).toHaveAttribute("inert");
    expect(region).toHaveClass("space-y-4");
    // The status is outside the hidden container, or it would say nothing.
    expect(region).not.toContainElement(screen.getByRole("status"));
  });
});

describe("Skeleton", () => {
  it("carries the class of the forced colors rule", () => {
    render(<Skeleton data-testid="bar" className="h-4 rounded-lg" />);
    const bar = screen.getByTestId("bar");
    expect(bar).toHaveClass("skeleton", "h-4", "rounded-lg", "bg-surface-tertiary");
    expect(bar).not.toHaveClass("rounded");
  });
});
