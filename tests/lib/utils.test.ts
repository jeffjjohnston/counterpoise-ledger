import { describe, it, expect, vi } from "vitest";
import { cn, selectInputContents } from "@/lib/utils";

describe("cn", () => {
  // cn is twMerge(clsx(inputs)). One mixed call needs both steps: clsx drops
  // the false and nullish inputs, and twMerge keeps the last of two
  // conflicting utilities but leaves the unrelated classes.
  it("drops falsy inputs and resolves conflicts in favor of the last", () => {
    const hidden = false;
    expect(cn("base px-4", hidden && "hidden", undefined, null, { active: true, off: false }, "px-6")).toBe(
      "base active px-6"
    );
  });
});

describe("selectInputContents", () => {
  it("selects the input's full contents", () => {
    const input = document.createElement("input");
    input.value = "123.45";
    document.body.appendChild(input);

    selectInputContents(input);

    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe("123.45".length);
    input.remove();
  });

  it("ignores InvalidStateError from input types that do not support selection", () => {
    const input = document.createElement("input");
    vi.spyOn(input, "select").mockImplementation(() => {
      throw new DOMException("not supported", "InvalidStateError");
    });

    expect(() => selectInputContents(input)).not.toThrow();
  });

  it("rethrows unexpected errors from select()", () => {
    const input = document.createElement("input");
    vi.spyOn(input, "select").mockImplementation(() => {
      throw new TypeError("unexpected bug");
    });

    expect(() => selectInputContents(input)).toThrow("unexpected bug");
  });
});
