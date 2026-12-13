import { describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { Drawer } from "@/components/ui/Drawer";

function Harness({ onClose = () => {} }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open menu</button>
      <Drawer
        open={open}
        onClose={() => {
          onClose();
          setOpen(false);
        }}
        label="Menu"
        closeLabel="Close menu"
        panelClassName="right-0 w-64"
      >
        <a href="/a">First link</a>
      </Drawer>
    </>
  );
}

describe("Drawer", () => {
  it("has no content and is not open while it is closed", () => {
    const { container } = render(<Harness />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(container.querySelector("dialog")).not.toHaveAttribute("open");
    expect(screen.queryByRole("link", { name: "First link", hidden: true })).not.toBeInTheDocument();
  });

  // close() gives the focus back to the opener only for a dialog that is in
  // the document, so the element must be there when the drawer closes.
  it("closes the dialog while it is in the document", () => {
    const connected: boolean[] = [];
    const close = HTMLDialogElement.prototype.close;
    const spy = vi.spyOn(HTMLDialogElement.prototype, "close").mockImplementation(function (this: HTMLDialogElement) {
      connected.push(this.isConnected);
      close.call(this);
    });
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    fireEvent.click(screen.getByRole("button", { name: "Close menu" }));
    expect(connected).toEqual([true]);
    spy.mockRestore();
  });

  it("opens as a named modal dialog and locks the page scroll", () => {
    const showModal = vi.spyOn(HTMLDialogElement.prototype, "showModal");
    render(<Harness />);

    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));

    const dialog = screen.getByRole("dialog", { name: "Menu" });
    expect(showModal).toHaveBeenCalledTimes(1);
    expect(dialog).toHaveAttribute("open");
    expect(document.body.style.overflow).toBe("hidden");
    showModal.mockRestore();
  });

  it("closes on Escape, on the scrim and on the close button", () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    const open = () => fireEvent.click(screen.getByRole("button", { name: "Open menu" }));

    // Escape arrives as the cancel event of the dialog.
    open();
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    open();
    fireEvent.click(screen.getByRole("dialog").firstElementChild!);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    open();
    fireEvent.click(screen.getByRole("button", { name: "Close menu" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    expect(onClose).toHaveBeenCalledTimes(3);
    expect(document.body.style.overflow).toBe("");
  });

  it("gives the focus back to the opener when it closes", () => {
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "Open menu" });
    opener.focus();
    fireEvent.click(opener);
    expect(screen.getByRole("button", { name: "Close menu" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Close menu" }));
    expect(opener).toHaveFocus();
  });
});
