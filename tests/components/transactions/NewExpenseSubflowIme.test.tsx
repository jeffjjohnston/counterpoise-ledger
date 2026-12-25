// An Enter that confirms an IME candidate (Japanese, Chinese, Korean input)
// must not create the expense account from a name that is not complete.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NewExpenseSubflow } from "@/components/transactions/NewExpenseSubflow";
import { ToastProvider } from "@/components/ui/ToastProvider";
import { apiAccount } from "@/tests/helpers/api-fixtures";

vi.mock("@/lib/navigation", async () =>
  (await import("@/tests/helpers/navigation")).mockNavigation({
    useParams: () => ({ bookId: "1" }),
  })
);

describe("NewExpenseSubflow and IME composition", () => {
  const fetchMock = vi.fn();
  const onToggle = vi.fn();
  const onNameChange = vi.fn();

  const posts = () =>
    fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "POST");

  const renderSubflow = () => {
    render(
      <ToastProvider>
        <NewExpenseSubflow
          accounts={[]}
          isOpen
          onToggle={onToggle}
          onCreated={vi.fn()}
          compact={false}
          name="こーひー"
          onNameChange={onNameChange}
          parentId={null}
          onParentIdChange={vi.fn()}
          isCreating={false}
          onCreatingChange={vi.fn()}
        />
      </ToastProvider>
    );
    return screen.getByLabelText("New Expense Name");
  };

  beforeEach(() => {
    fetchMock.mockReset();
    onToggle.mockReset();
    onNameChange.mockReset();
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => apiAccount({ id: 9, type: "expense" }) });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not create the account on the Enter that confirms a candidate", () => {
    const input = renderSubflow();
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(posts()).toHaveLength(0);
  });

  it("does not create the account on a Safari confirming Enter (key code 229)", () => {
    const input = renderSubflow();
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(posts()).toHaveLength(0);
  });

  it("does not close the panel on the Escape that cancels a composition", () => {
    const input = renderSubflow();
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    expect(onToggle).not.toHaveBeenCalled();
    expect(onNameChange).not.toHaveBeenCalled();
  });

  it("creates the account on a plain Enter", async () => {
    const input = renderSubflow();
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
    await waitFor(() => expect(posts()).toHaveLength(1));
  });
});
