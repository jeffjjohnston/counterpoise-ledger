import { describe, it, expect, vi } from "vitest";
import { useLayoutEffect, useRef } from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import { Modal, isModalOpen, useMarkModalTouched } from "@/components/ui/Modal";
import { PayeeAutocomplete } from "@/components/ui/PayeeAutocomplete";

// Presses Escape from a layout effect each time `value` changes after the
// first render. A layout effect of a later sibling runs in the same commit as
// the Modal's own render, before React runs any passive effect. This is the
// earliest moment that a real key press can come after the screen changes.
function EscapeOnChange({ value }: { value: unknown }) {
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    fireEvent.keyDown(document, { key: "Escape" });
  }, [value]);
  return null;
}

function CloseWhen({ closable, onClose }: { closable: boolean; onClose: () => void }) {
  const handleClose = () => {
    if (closable) onClose();
  };
  return (
    <>
      <Modal isOpen onClose={handleClose} title="Guarded">
        <p>Body</p>
      </Modal>
      <EscapeOnChange value={closable} />
    </>
  );
}

describe("Modal", () => {
  it("uses the onClose of the latest commit for an Escape that comes before the passive effects run", () => {
    const onClose = vi.fn();
    const view = render(<CloseWhen closable={false} onClose={onClose} />);

    view.rerender(<CloseWhen closable onClose={onClose} />);
    expect(onClose).toHaveBeenCalledTimes(1);

    view.rerender(<CloseWhen closable={false} onClose={onClose} />);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  const defaultProps = {
    isOpen: true,
    onClose: vi.fn(),
    title: "Test Modal",
    children: <p>Modal content</p>,
  };

  it("renders title and children when open", () => {
    render(<Modal {...defaultProps} />);
    expect(screen.getByText("Test Modal")).toBeInTheDocument();
    expect(screen.getByText("Modal content")).toBeInTheDocument();
  });

  it("renders nothing when closed", () => {
    render(<Modal {...defaultProps} isOpen={false} />);
    expect(screen.queryByText("Test Modal")).not.toBeInTheDocument();
  });

  it("calls onClose when close button is clicked", () => {
    const onClose = vi.fn();
    render(<Modal {...defaultProps} onClose={onClose} />);
    const buttons = screen.getAllByRole("button");
    fireEvent.click(buttons[0]);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("calls onClose when Escape key is pressed", () => {
    const onClose = vi.fn();
    render(<Modal {...defaultProps} onClose={onClose} />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("leaves an Escape that a control in it has used", () => {
    const onClose = vi.fn();
    render(
      <Modal {...defaultProps} onClose={onClose}>
        <PayeeAutocomplete payees={[{ id: 1, name: "Grocer" }]} value={null} onChange={vi.fn()} label="Payee" />
      </Modal>
    );
    const input = screen.getByRole("combobox", { name: "Payee" });
    fireEvent.focus(input);
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    // The first Escape closes the list only.
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    // The second Escape, with the list closed, closes the modal.
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("does not close on the Escape that cancels an IME composition", () => {
    const onClose = vi.fn();
    render(<Modal {...defaultProps} onClose={onClose} />);
    fireEvent.keyDown(document, { key: "Escape", isComposing: true });
    // Safari: `isComposing` can be false, but the key code is 229.
    fireEvent.keyDown(document, { key: "Escape", keyCode: 229 });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape", keyCode: 27 });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("calls onClose when overlay backdrop is clicked", () => {
    const onClose = vi.fn();
    const { container } = render(<Modal {...defaultProps} onClose={onClose} />);
    const overlay = container.firstChild as HTMLElement;
    fireEvent.click(overlay);
    expect(onClose).toHaveBeenCalled();
  });

  it("does not close when a drag that starts in the dialog ends on the backdrop", () => {
    const onClose = vi.fn();
    const { container } = render(<Modal {...defaultProps} onClose={onClose} />);
    const overlay = container.firstChild as HTMLElement;
    // The press is in the dialog. The release is on the backdrop, so the
    // browser sends the click to their common ancestor: the backdrop.
    fireEvent.pointerDown(screen.getByRole("dialog").firstElementChild!);
    fireEvent.click(overlay);
    expect(onClose).not.toHaveBeenCalled();

    // A press that starts and ends on the backdrop still closes.
    fireEvent.pointerDown(overlay);
    fireEvent.click(overlay);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("does not call onClose when modal content is clicked", () => {
    const onClose = vi.fn();
    render(<Modal {...defaultProps} onClose={onClose} />);
    fireEvent.click(screen.getByText("Modal content"));
    expect(onClose).not.toHaveBeenCalled();
  });

  // PlaidBanner renders a ConfirmModal inside TransactionForm, which the
  // transactions page renders inside a Modal. Before this, one Escape closed
  // both — discarding the edit in progress — and closing the confirmation
  // unlocked page scroll behind the editor that was still open.
  describe("nested modals", () => {
    function Nested({
      innerOpen,
      onOuterClose,
      onInnerClose,
    }: {
      innerOpen: boolean;
      onOuterClose: () => void;
      onInnerClose: () => void;
    }) {
      return (
        <Modal isOpen onClose={onOuterClose} title="Edit transaction">
          <p>Outer content</p>
          <Modal isOpen={innerOpen} onClose={onInnerClose} title="Unlink from Plaid?">
            <p>Inner content</p>
          </Modal>
        </Modal>
      );
    }

    it("opens simultaneous nested dialogs from the outside in", () => {
      const show = vi.spyOn(HTMLDialogElement.prototype, "showModal");
      try {
        render(<Nested innerOpen onOuterClose={vi.fn()} onInnerClose={vi.fn()} />);
        const outer = screen.getByRole("dialog", { name: "Edit transaction" });
        const inner = screen.getByRole("dialog", { name: "Unlink from Plaid?" });
        expect(show.mock.contexts).toEqual([outer, inner]);
        expect(inner.contains(document.activeElement)).toBe(true);
      } finally {
        show.mockRestore();
      }
    });

    it("closes only the topmost modal on Escape", () => {
      const onOuterClose = vi.fn();
      const onInnerClose = vi.fn();

      render(
        <Nested innerOpen onOuterClose={onOuterClose} onInnerClose={onInnerClose} />
      );

      fireEvent.keyDown(document, { key: "Escape" });

      expect(onInnerClose).toHaveBeenCalledOnce();
      expect(onOuterClose).not.toHaveBeenCalled();
    });

    it("hands Escape back to the outer modal once the inner one closes", () => {
      const onOuterClose = vi.fn();
      const onInnerClose = vi.fn();

      const { rerender } = render(
        <Nested innerOpen onOuterClose={onOuterClose} onInnerClose={onInnerClose} />
      );

      rerender(
        <Nested
          innerOpen={false}
          onOuterClose={onOuterClose}
          onInnerClose={onInnerClose}
        />
      );

      fireEvent.keyDown(document, { key: "Escape" });

      expect(onOuterClose).toHaveBeenCalledOnce();
      expect(onInnerClose).not.toHaveBeenCalled();
    });

    it("keeps the outer native dialog open when the inner one closes", () => {
      const props = { onOuterClose: vi.fn(), onInnerClose: vi.fn() };
      const { rerender, container } = render(<Nested innerOpen {...props} />);
      expect(container.querySelectorAll("dialog[open]")).toHaveLength(2);
      rerender(<Nested innerOpen={false} {...props} />);
      expect(container.querySelectorAll("dialog[open]")).toHaveLength(1);
    });
  });

  it("applies size classes", () => {
    const { container } = render(<Modal {...defaultProps} size="xl" />);
    const modalBox = container.querySelector(".sm\\:max-w-5xl");
    expect(modalBox).toBeInTheDocument();
  });

  it("defaults to md size", () => {
    const { container } = render(<Modal {...defaultProps} />);
    const modalBox = container.querySelector(".sm\\:max-w-lg");
    expect(modalBox).toBeInTheDocument();
  });

  describe("as a dialog", () => {
    it("is a labelled modal dialog with a named close button", () => {
      render(<Modal {...defaultProps} />);
      const dialog = screen.getByRole("dialog", { name: "Test Modal" });
      expect(dialog).toBeInstanceOf(HTMLDialogElement);
      expect(dialog).toHaveAttribute("open");
      expect(screen.getByRole("button", { name: "Close dialog" })).toBeInTheDocument();
    });

    it("moves focus into the dialog and back to the opener when it closes", () => {
      const opener = document.createElement("button");
      document.body.appendChild(opener);
      opener.focus();
      const { rerender } = render(
        <Modal {...defaultProps}>
          <input aria-label="First field" />
        </Modal>
      );
      expect(screen.getByLabelText("First field")).toHaveFocus();
      rerender(
        <Modal {...defaultProps} isOpen={false}>
          <input aria-label="First field" />
        </Modal>
      );
      expect(opener).toHaveFocus();
      opener.remove();
    });

    it("tells the shortcuts that a dialog is open", () => {
      const { rerender } = render(<Modal {...defaultProps} />);
      expect(isModalOpen()).toBe(true);
      rerender(<Modal {...defaultProps} isOpen={false} />);
      expect(isModalOpen()).toBe(false);
    });
  });

  describe("confirmDiscard", () => {
    const editor = (onClose: () => void) => (
      <Modal {...defaultProps} onClose={onClose} confirmDiscard>
        <input aria-label="Description" />
      </Modal>
    );

    it("restores a controlled editor after a noncancelable platform close", () => {
      const onClose = vi.fn();
      render(editor(onClose));
      const field = screen.getByLabelText("Description");
      fireEvent.change(field, { target: { value: "Unsaved" } });
      const dialog = screen.getByRole("dialog") as HTMLDialogElement;
      fireEvent(dialog, new Event("cancel", { cancelable: true }));
      fireEvent(dialog, new Event("cancel"));
      dialog.close();
      fireEvent(dialog, new Event("close"));
      expect(dialog.open).toBe(true);
      expect(field).toHaveValue("Unsaved");
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
      expect(field).toHaveValue("Unsaved");
    });

    it("closes at once when nothing was changed", () => {
      const onClose = vi.fn();
      render(editor(onClose));
      fireEvent.keyDown(document, { key: "Escape" });
      expect(onClose).toHaveBeenCalledOnce();
    });

    it("asks before Escape discards a change, and keeps editing on request", () => {
      const onClose = vi.fn();
      render(editor(onClose));
      fireEvent.input(screen.getByLabelText("Description"), { target: { value: "Groceries" } });
      fireEvent.keyDown(document, { key: "Escape" });
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByRole("alertdialog", { name: "Discard changes?" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
    });

    it("closes after Discard, from the backdrop as from Escape", () => {
      const onClose = vi.fn();
      const { container } = render(editor(onClose));
      fireEvent.input(screen.getByLabelText("Description"), { target: { value: "Groceries" } });
      fireEvent.click(container.firstChild as Element);
      fireEvent.click(screen.getByRole("button", { name: "Discard" }));
      expect(onClose).toHaveBeenCalledOnce();
    });
  });

  describe("controls with no DOM input event, focus fallbacks", () => {
    function PickButton() {
      const markTouched = useMarkModalTouched();
      return <button type="button" onClick={markTouched}>Pick an account</button>;
    }

    it("asks before discarding a change that a custom control reported", () => {
      const onClose = vi.fn();
      render(
        <Modal {...defaultProps} onClose={onClose} confirmDiscard>
          <PickButton />
        </Modal>
      );
      fireEvent.click(screen.getByRole("button", { name: "Pick an account" }));
      fireEvent.keyDown(document, { key: "Escape" });
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    });

    it("puts focus back on the edited field after Keep editing", () => {
      render(
        <Modal {...defaultProps} confirmDiscard>
          <input aria-label="Description" />
        </Modal>
      );
      const field = screen.getByLabelText("Description");
      field.focus();
      fireEvent.input(field, { target: { value: "x" } });
      fireEvent.keyDown(document, { key: "Escape" });
      fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
      expect(field).toHaveFocus();
    });

    it("focuses the dialog when a disabled fieldset turns off every field", () => {
      render(
        <Modal {...defaultProps}>
          <fieldset disabled>
            <input aria-label="Date" />
          </fieldset>
        </Modal>
      );
      expect(screen.getByRole("dialog")).toHaveFocus();
    });
  });

  it("sees a payee picked from the list in text mode, the mode of the editor", () => {
    const onClose = vi.fn();
    render(
      <Modal {...defaultProps} onClose={onClose} confirmDiscard>
        <PayeeAutocomplete
          payees={[{ id: 1, name: "Shell" }]}
          textValue=""
          onTextChange={vi.fn()}
          placeholder="Payee"
        />
      </Modal>
    );
    const field = screen.getByPlaceholderText("Payee");
    fireEvent.focus(field);
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.mouseDown(screen.getByText("Shell"));
    fireEvent.click(screen.getByText("Shell"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("counts a click on a body button as a change, unless it is neutral", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <Modal {...defaultProps} onClose={onClose} confirmDiscard>
        <button type="button" data-modal-neutral>Show details</button>
        <button type="button">Swap accounts</button>
      </Modal>
    );
    fireEvent.click(screen.getByRole("button", { name: "Show details" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();

    onClose.mockClear();
    rerender(
      <Modal {...defaultProps} onClose={onClose} confirmDiscard isOpen={false}>
        <button type="button">Swap accounts</button>
      </Modal>
    );
    rerender(
      <Modal {...defaultProps} onClose={onClose} confirmDiscard>
        <button type="button">Swap accounts</button>
      </Modal>
    );
    fireEvent.click(screen.getByRole("button", { name: "Swap accounts" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });
});
