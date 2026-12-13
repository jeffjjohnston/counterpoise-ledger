import { describe, it, expect } from "vitest";
import { isImeComposing } from "@/lib/ime";

describe("isImeComposing", () => {
  it("is false for a plain key", () => {
    expect(isImeComposing({ keyCode: 13 })).toBe(false);
    expect(isImeComposing({ keyCode: 13, isComposing: false, nativeEvent: { isComposing: false } })).toBe(false);
  });

  it("is true for a DOM event that reports a composition", () => {
    expect(isImeComposing({ keyCode: 13, isComposing: true })).toBe(true);
  });

  it("is true for a React event whose native event reports a composition", () => {
    expect(isImeComposing({ keyCode: 13, nativeEvent: { isComposing: true } })).toBe(true);
  });

  // Safari sends `compositionend` before the Enter that confirms the
  // candidate, so `isComposing` is false there. The key code is still 229.
  it("is true for key code 229 with no composition flag", () => {
    expect(isImeComposing({ keyCode: 229, isComposing: false })).toBe(true);
  });
});
