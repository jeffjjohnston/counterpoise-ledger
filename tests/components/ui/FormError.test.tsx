import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { FormError, useFormError } from "@/components/ui/FormError";
import { Input } from "@/components/ui/Input";

describe("FormError", () => {
  it("shows nothing without a message", () => {
    const { container } = render(<FormError message="" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("is an alert, with a mark that is not a color", () => {
    render(<FormError message="Invalid credentials" />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Error: Invalid credentials");
    expect(alert.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });
});

function Form() {
  const formError = useFormError<"name" | "code">();
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        formError.show("Name is required", "name");
      }}
    >
      <FormError {...formError.props} />
      <Input label="Name" {...formError.field("name")} onChange={() => formError.changed("name")} />
      <Input label="Code" {...formError.field("code")} />
      <button type="submit">Save</button>
      <button type="button" onClick={() => formError.show("Server error")}>
        Fail
      </button>
    </form>
  );
}

describe("useFormError", () => {
  it("marks the named field, links it to the message and focuses it", () => {
    render(<Form />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(screen.getByRole("alert")).toHaveTextContent("Name is required");
    const name = screen.getByLabelText("Name");
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(name).toHaveAccessibleDescription("Error: Name is required");
    expect(document.activeElement).toBe(name);
    expect(screen.getByLabelText("Code")).not.toHaveAttribute("aria-invalid");
  });

  it("removes the mark, and keeps the message, when the field changes", () => {
    render(<Form />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "x" } });

    expect(screen.getByLabelText("Name")).not.toHaveAttribute("aria-invalid");
    expect(screen.getByRole("alert")).toHaveTextContent("Name is required");
  });

  it("marks no field for a message that names none", () => {
    render(<Form />);
    fireEvent.click(screen.getByRole("button", { name: "Fail" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Server error");
    expect(screen.getByLabelText("Name")).not.toHaveAttribute("aria-invalid");
  });
});
