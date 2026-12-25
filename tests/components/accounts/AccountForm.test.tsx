import { describe, it, expect, vi } from "vitest";
import { act, render, screen, fireEvent } from "@testing-library/react";
import { AccountForm } from "@/components/accounts/AccountForm";
import type { AccountWithBalance } from "@/types";

vi.mock("@/components/ui/AccountAutocomplete", () => ({
  AccountAutocomplete: ({ label }: { label?: string }) => <div data-testid="account-autocomplete">{label}</div>,
}));

// A parent with its own icon ("Automobile", 🚗) and two children: one with
// no icon of its own ("Gasoline", inherits 🚗) and one top-level category
// with no ancestor at all ("Entertainment", no icon anywhere in its chain).
const automobileAccount: AccountWithBalance = {
  id: 10, bookId: 1, name: "Automobile", type: "expense", subtype: null,
  parentId: null, isActive: true, isFavorite: false, isInvestmentCash: false,
  icon: "🚗", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  balance: 0, hasTransactions: false,
};
const gasolineAccount: AccountWithBalance = {
  id: 11, bookId: 1, name: "Automobile:Gasoline", type: "expense", subtype: null,
  parentId: 10, isActive: true, isFavorite: false, isInvestmentCash: false,
  icon: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  balance: 0, hasTransactions: false,
};
const entertainmentAccount: AccountWithBalance = {
  id: 12, bookId: 1, name: "Entertainment", type: "expense", subtype: null,
  parentId: null, isActive: true, isFavorite: false, isInvestmentCash: false,
  icon: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  balance: 0, hasTransactions: false,
};
const iconAccounts = [automobileAccount, gasolineAccount, entertainmentAccount];

describe("AccountForm", () => {
  it("renders empty form for new account", () => {
    render(<AccountForm onSubmit={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByLabelText("Account Name")).toHaveValue("");
    expect(screen.getByText("Create Account")).toBeInTheDocument();
  });

  it("pre-fills fields for existing account", () => {
    const account = {
      id: 1, bookId: 1, name: "Chase Checking", type: "asset" as const,
      subtype: "bank" as const, parentId: null, isActive: true, isInvestmentCash: false,
      icon: null,
      isFavorite: false, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    };

    render(
      <AccountForm account={account} onSubmit={vi.fn()} onCancel={vi.fn()} />
    );

    expect(screen.getByLabelText("Account Name")).toHaveValue("Chase Checking");
    expect(screen.getByText("Save Changes")).toBeInTheDocument();
  });

  it("shows active checkbox only for existing accounts", () => {
    render(<AccountForm onSubmit={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByText("Active")).not.toBeInTheDocument();
  });

  it("shows active checkbox when editing an account", () => {
    const account = {
      id: 1, bookId: 1, name: "Test", type: "asset" as const,
      subtype: null, parentId: null, isActive: true, isInvestmentCash: false,
      icon: null,
      isFavorite: false, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    };

    render(
      <AccountForm account={account} onSubmit={vi.fn()} onCancel={vi.fn()} />
    );
    expect(screen.getByText("Active")).toBeInTheDocument();
  });

  it("has a Delete button only when the caller gives onDelete, and it does not submit", () => {
    const account = {
      id: 1, bookId: 1, name: "Test", type: "asset" as const,
      subtype: null, parentId: null, isActive: true, icon: null,
    };
    const onSubmit = vi.fn();
    const onDelete = vi.fn();
    const { rerender } = render(<AccountForm account={account} onSubmit={onSubmit} onCancel={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();

    rerender(<AccountForm account={account} onSubmit={onSubmit} onCancel={vi.fn()} onDelete={onDelete} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("calls onSubmit with form data", () => {
    const onSubmit = vi.fn();
    render(<AccountForm onSubmit={onSubmit} onCancel={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Account Name"), {
      target: { value: "New Account" },
    });

    fireEvent.click(screen.getByText("Create Account"));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "New Account",
        type: "asset",
      })
    );
  });

  it("calls onCancel when cancel button clicked", () => {
    const onCancel = vi.fn();
    render(<AccountForm onSubmit={vi.fn()} onCancel={onCancel} />);

    fireEvent.click(screen.getByText("Cancel"));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("shows subtype dropdown for asset type", () => {
    render(<AccountForm onSubmit={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByLabelText("Subtype")).toBeInTheDocument();
  });

  it("hides subtype dropdown for income type", () => {
    render(<AccountForm onSubmit={vi.fn()} onCancel={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Account Type"), {
      target: { value: "income" },
    });

    expect(screen.queryByLabelText("Subtype")).not.toBeInTheDocument();
  });

  it("shows the Icon field only for income and expense accounts", () => {
    render(<AccountForm onSubmit={vi.fn()} onCancel={vi.fn()} />);

    // Default type is asset — not a category, so no Icon field.
    expect(screen.queryByText("Icon")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Account Type"), {
      target: { value: "expense" },
    });

    expect(screen.getByText("Icon")).toBeInTheDocument();
  });

  it("shows the inherited icon message naming the ancestor (state a)", () => {
    render(
      <AccountForm
        account={gasolineAccount}
        accounts={iconAccounts}
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(screen.getByText(/Inherits/)).toBeInTheDocument();
    expect(screen.getByText("Automobile")).toBeInTheDocument();
  });

  it("shows the no-icon message when no ancestor supplies one (state b)", () => {
    render(
      <AccountForm
        account={entertainmentAccount}
        accounts={iconAccounts}
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(
      screen.getByText("No icon — the full category path is shown")
    ).toBeInTheDocument();
  });

  it("lets the user set an override icon, then revert to inherited (state c)", () => {
    render(
      <AccountForm
        account={gasolineAccount}
        accounts={iconAccounts}
        onSubmit={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Choose an icon" }));
    fireEvent.click(screen.getByText("🎯"));

    expect(screen.getByText(/Overrides 🚗/)).toBeInTheDocument();
    const useInherited = screen.getByRole("button", { name: "use inherited" });

    fireEvent.click(useInherited);

    expect(screen.getByText(/Inherits/)).toBeInTheDocument();
    expect(screen.getByText("Automobile")).toBeInTheDocument();
  });

  it("submits the chosen icon in the payload for a category account", () => {
    const onSubmit = vi.fn();
    render(
      <AccountForm
        account={gasolineAccount}
        accounts={iconAccounts}
        onSubmit={onSubmit}
        onCancel={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Choose an icon" }));
    fireEvent.click(screen.getByText("🎯"));
    fireEvent.click(screen.getByText("Save Changes"));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ icon: "🎯" })
    );
  });

  it("submits icon: undefined for a non-category account type, leaving the column untouched", () => {
    // Deliberately not `null`: the PUT route only writes the column when
    // `icon !== undefined`, so a non-category's icon (settable via the API
    // or a future MCP tool, which the column permits) survives an edit made
    // through this form instead of being silently cleared.
    const onSubmit = vi.fn();
    render(<AccountForm onSubmit={onSubmit} onCancel={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Account Name"), {
      target: { value: "New Asset" },
    });
    fireEvent.click(screen.getByText("Create Account"));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ icon: undefined })
    );
  });
  it("sends one submit when the user submits again during the save", async () => {
    let finish: () => void = () => undefined;
    const onSubmit = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    render(<AccountForm onSubmit={onSubmit} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Account Name"), { target: { value: "New Account" } });
    const button = screen.getByRole("button", { name: "Create Account" });
    const form = button.closest("form")!;

    fireEvent.submit(form);
    fireEvent.submit(form);

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(button).toBeDisabled();
    // The fields take no input during the save. A success closes the form,
    // and text typed during the save would be lost.
    expect(screen.getByLabelText("Account Name")).toBeDisabled();

    // A failed save leaves the form open, so the button must work again.
    await act(async () => finish());
    expect(button).toBeEnabled();
    expect(screen.getByLabelText("Account Name")).toBeEnabled();
    fireEvent.submit(form);
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  describe("owner", () => {
    const checking: AccountWithBalance = {
      id: 20, bookId: 1, name: "Checking", type: "asset", subtype: "bank",
      parentId: null, isActive: true, isFavorite: false, isInvestmentCash: false,
      icon: null, owner: "Joint", createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z", balance: 0, hasTransactions: false,
    };
    const brokerage: AccountWithBalance = {
      ...checking, id: 21, name: "Brokerage", subtype: "investment", owner: "Sarah",
    };
    const card: AccountWithBalance = {
      ...checking, id: 22, name: "Card", type: "liability", subtype: "credit_card", owner: "sarah",
    };

    it("offers an Owner field for asset and liability accounts only", () => {
      render(<AccountForm onSubmit={vi.fn()} onCancel={vi.fn()} />);
      expect(screen.getByLabelText(/^Owner/)).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText("Account Type"), { target: { value: "liability" } });
      expect(screen.getByLabelText(/^Owner/)).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText("Account Type"), { target: { value: "expense" } });
      expect(screen.queryByLabelText(/^Owner/)).not.toBeInTheDocument();
    });

    it("suggests the book's owners once each, whatever their case", () => {
      render(
        <AccountForm accounts={[checking, brokerage, card]} onSubmit={vi.fn()} onCancel={vi.fn()} />
      );
      const field = screen.getByLabelText(/^Owner/);
      const list = document.getElementById(field.getAttribute("list") ?? "");
      expect(
        [...(list?.querySelectorAll("option") ?? [])].map((option) => option.value)
      ).toEqual(["Joint", "Sarah"]);
    });

    it("submits the trimmed owner, and null when it is cleared", () => {
      const onSubmit = vi.fn();
      const { unmount } = render(
        <AccountForm account={checking} onSubmit={onSubmit} onCancel={vi.fn()} />
      );
      expect(screen.getByLabelText(/^Owner/)).toHaveValue("Joint");

      fireEvent.change(screen.getByLabelText(/^Owner/), { target: { value: "  Michael " } });
      fireEvent.click(screen.getByText("Save Changes"));
      expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ owner: "Michael" }));
      unmount();

      render(<AccountForm account={checking} onSubmit={onSubmit} onCancel={vi.fn()} />);
      fireEvent.change(screen.getByLabelText(/^Owner/), { target: { value: "   " } });
      fireEvent.click(screen.getByText("Save Changes"));
      expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ owner: null }));
    });

    it("submits owner: undefined for a category, leaving the column untouched", () => {
      const onSubmit = vi.fn();
      render(<AccountForm onSubmit={onSubmit} onCancel={vi.fn()} />);
      fireEvent.change(screen.getByLabelText("Account Type"), { target: { value: "expense" } });
      fireEvent.change(screen.getByLabelText("Account Name"), { target: { value: "Dining" } });
      fireEvent.click(screen.getByText("Create Account"));
      expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ owner: undefined }));
    });
  });
});
