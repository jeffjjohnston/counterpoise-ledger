import { describe, it, expect, vi, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";

const location = vi.hoisted(() => ({ pathname: "/b/1/payees/5", search: "" }));
vi.mock("@/lib/navigation", () => ({
  usePathname: () => location.pathname,
  useSearchParams: () => new URLSearchParams(location.search),
}));

import { ConfirmProvider, useConfirm, type Confirm } from "@/components/ui/ConfirmProvider";

/** Hands the confirm function of its place in the tree to the test. */
function Child({ take }: { take: (confirm: Confirm) => void }) {
  const confirm = useConfirm();
  useEffect(() => take(confirm), [confirm, take]);
  return null;
}

/** Renders the provider and gives the confirm function of a child. */
function renderConfirm(): { confirm: () => Confirm; rerender: () => void } {
  const held: { confirm: Confirm | null } = { confirm: null };
  const take = (confirm: Confirm) => {
    held.confirm = confirm;
  };
  const tree = () => (
    <ConfirmProvider>
      <Child take={take} />
    </ConfirmProvider>
  );
  const { rerender } = render(tree());
  return { confirm: () => held.confirm!, rerender: () => rerender(tree()) };
}

const OPTIONS = { title: "Delete payee?", body: "The payee is deleted.", confirmLabel: "Delete" };

describe("ConfirmProvider", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    location.pathname = "/b/1/payees/5";
    location.search = "";
  });

  it("gives true when the user confirms, and false when the user cancels", async () => {
    const { confirm } = renderConfirm();
    let answer: Promise<boolean>;
    act(() => {
      answer = confirm()(OPTIONS);
    });
    expect(screen.getByRole("dialog", { name: "Delete payee?" })).toBeInTheDocument();
    expect(screen.getByText("The payee is deleted.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await expect(answer!).resolves.toBe(true);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    act(() => {
      answer = confirm()(OPTIONS);
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await expect(answer!).resolves.toBe(false);

    act(() => {
      answer = confirm()(OPTIONS);
    });
    fireEvent.keyDown(document, { key: "Escape" });
    await expect(answer!).resolves.toBe(false);
  });

  it("cancels an open request when a second one comes", async () => {
    const { confirm } = renderConfirm();
    let first: Promise<boolean>;
    let second: Promise<boolean>;
    act(() => {
      first = confirm()(OPTIONS);
    });
    act(() => {
      second = confirm()({ ...OPTIONS, title: "Delete account?" });
    });
    await expect(first!).resolves.toBe(false);
    expect(screen.getByRole("dialog", { name: "Delete account?" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await expect(second!).resolves.toBe(true);
  });

  it("cancels an open request when the page changes", async () => {
    const { confirm, rerender } = renderConfirm();
    let answer: Promise<boolean>;
    act(() => {
      answer = confirm()(OPTIONS);
    });
    location.pathname = "/b/2/payees";
    rerender();
    await expect(answer!).resolves.toBe(false);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("uses the browser's confirm outside a provider", async () => {
    const native = vi.spyOn(window, "confirm").mockReturnValue(true);
    const held: { confirm: Confirm | null } = { confirm: null };
    render(<Child take={(confirm) => { held.confirm = confirm; }} />);
    await expect(held.confirm!(OPTIONS)).resolves.toBe(true);
    expect(native).toHaveBeenCalledWith("The payee is deleted.");
  });
});
