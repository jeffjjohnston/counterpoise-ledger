import { describe, it, expect, vi, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { AccountAutocomplete } from "@/components/ui/AccountAutocomplete";
import { PayeeAutocomplete } from "@/components/ui/PayeeAutocomplete";
import type { AccountWithBalance } from "@/types";

/**
 * The combobox behavior that the three autocompletes share
 * (components/ui/useCombobox.ts), through PayeeAutocomplete and
 * AccountAutocomplete.
 */
const payees = [
  { id: 1, name: "Grocer" },
  { id: 2, name: "Gas Station" },
  { id: 3, name: "Gym" },
];

describe("useCombobox", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is a combobox that names its list and the highlighted option", () => {
    render(<PayeeAutocomplete payees={payees} value={null} onChange={vi.fn()} label="Payee" />);
    const input = screen.getByRole("combobox", { name: "Payee" });
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).toHaveAttribute("aria-autocomplete", "list");

    fireEvent.focus(input);
    expect(input).toHaveAttribute("aria-expanded", "true");
    const listbox = screen.getByRole("listbox", { name: "Payee options" });
    expect(input).toHaveAttribute("aria-controls", listbox.id);
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(3);
    // Options are not tab stops: Tab goes on to the next field.
    for (const option of options) expect(option).toHaveAttribute("tabindex", "-1");
    expect(input).toHaveAttribute("aria-activedescendant", options[0].id);
    expect(options[0]).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute("aria-activedescendant", options[1].id);
    expect(options[1]).toHaveAttribute("aria-selected", "true");
    expect(options[0]).toHaveAttribute("aria-selected", "false");
  });

  it("keeps the focus in the input when an option is pressed", () => {
    const onChange = vi.fn();
    render(<PayeeAutocomplete payees={payees} value={null} onChange={onChange} label="Payee" />);
    fireEvent.focus(screen.getByRole("combobox"));
    const option = screen.getByRole("option", { name: "Gym" });
    // The press is cancelled, so the input does not blur before the click.
    expect(fireEvent.mouseDown(option)).toBe(false);
    fireEvent.click(option);
    expect(onChange).toHaveBeenCalledWith(3);
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    // The focus stayed in the input, so a click on it opens the list again.
    fireEvent.click(screen.getByRole("combobox"));
    expect(screen.getByRole("listbox")).toBeInTheDocument();
  });

  it("names the clear button", () => {
    render(<PayeeAutocomplete payees={payees} value={2} onChange={vi.fn()} label="Payee" />);
    expect(screen.getByRole("button", { name: "Clear Payee" })).toBeInTheDocument();
  });

  it("stays open when the focus comes back before the blur delay ends", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const accounts = [
      { id: 1, name: "Checking", type: "asset", subtype: null, parentId: null, isActive: true },
      { id: 2, name: "Savings", type: "asset", subtype: null, parentId: null, isActive: true },
    ] as unknown as AccountWithBalance[];
    render(<AccountAutocomplete accounts={accounts} value={null} onChange={vi.fn()} label="Account" />);
    const input = screen.getByRole("combobox", { name: "Account" });
    fireEvent.focus(input);
    fireEvent.blur(input);
    fireEvent.focus(input);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.getByRole("listbox", { name: "Account options" })).toBeInTheDocument();

    fireEvent.blur(input);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});
