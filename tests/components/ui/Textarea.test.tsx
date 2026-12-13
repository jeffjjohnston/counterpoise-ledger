import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { Textarea } from "@/components/ui/Textarea";

describe("Textarea", () => {
  it("renders a labeled textarea", () => {
    render(<Textarea id="notes" label="Notes" />);

    expect(screen.getByLabelText("Notes")).toBeInTheDocument();
  });

  it("handles value changes", () => {
    const handleChange = vi.fn();
    render(<Textarea id="notes" onChange={handleChange} />);

    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "Updated notes" },
    });

    expect(handleChange).toHaveBeenCalled();
  });

  it("renders compact label styling", () => {
    render(<Textarea id="notes" label="Notes" size="compact" />);

    expect(screen.getByText("Notes")).toHaveClass("text-xs");
  });

  it("renders an error message and error styles", () => {
    render(<Textarea id="notes" error="Required" />);

    expect(screen.getByText("Required")).toBeInTheDocument();
    expect(screen.getByRole("textbox")).toHaveClass("border-border-danger");
  });

  it("names the textarea from its label when the caller gives no id", () => {
    render(<Textarea label="Notes" />);
    expect(screen.getByRole("textbox", { name: "Notes" })).toBeInTheDocument();
  });
  describe("error", () => {
    it("links the error message to the control and marks the control invalid", () => {
      render(<Textarea label="Name" error="This field is required" />);
      const control = screen.getByRole("textbox", { name: "Name" });
      expect(control).toHaveAttribute("aria-invalid", "true");
      // The words "Error:" are the mark that is not a color.
      expect(control).toHaveAccessibleDescription("Error: This field is required");
    });

    it("adds the error to the caller's aria-describedby, and does not replace it", () => {
      render(
        <>
          <p id="hint">Use letters only</p>
          <Textarea label="Name" error="This field is required" aria-describedby="hint" />
        </>
      );
      const control = screen.getByRole("textbox", { name: "Name" });
      expect(control.getAttribute("aria-describedby")?.split(" ")[0]).toBe("hint");
      expect(control).toHaveAccessibleDescription("Use letters only Error: This field is required");
    });

    it("keeps only the caller's description, and no aria-invalid, without an error", () => {
      render(
        <>
          <p id="hint">Use letters only</p>
          <Textarea label="Name" aria-describedby="hint" />
        </>
      );
      const control = screen.getByRole("textbox", { name: "Name" });
      expect(control).not.toHaveAttribute("aria-invalid");
      expect(control).toHaveAttribute("aria-describedby", "hint");
    });

    it("shows the error state for a caller's aria-invalid with no message", () => {
      render(<Textarea label="Name" aria-invalid />);
      const control = screen.getByRole("textbox", { name: "Name" });
      expect(control).toHaveAttribute("aria-invalid", "true");
      expect(control).toHaveClass("border-border-danger");
      expect(control).not.toHaveAttribute("aria-describedby");
    });

    it("gives each control its own error id", () => {
      render(
        <>
          <Textarea label="First" error="Wrong" />
          <Textarea label="Second" error="Wrong" />
        </>
      );
      const first = screen.getByRole("textbox", { name: "First" }).getAttribute("aria-describedby");
      const second = screen.getByRole("textbox", { name: "Second" }).getAttribute("aria-describedby");
      expect(first).toBeTruthy();
      expect(first).not.toBe(second);
    });
  });
});
