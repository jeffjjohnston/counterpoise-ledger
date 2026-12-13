// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { measureDropdown } from "@/lib/dropdown-placement";

const rect = (top: number, bottom: number) =>
  ({ top, bottom, height: bottom - top, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;

/** A field in an optional scroll box. The screen is 768 high (jsdom). */
function field(fieldRect: DOMRect, boxRect?: DOMRect) {
  const box = document.createElement("div");
  if (boxRect) {
    box.style.overflowY = "auto";
    box.getBoundingClientRect = () => boxRect;
  }
  const anchor = document.createElement("div");
  anchor.getBoundingClientRect = () => fieldRect;
  box.append(anchor);
  document.body.append(box);
  return anchor;
}

describe("measureDropdown", () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("opens below when the dropdown fits there", () => {
    expect(measureDropdown(field(rect(100, 140)), 320)).toEqual({ placement: "bottom", maxHeight: undefined });
  });

  it("opens above when the screen has no room below", () => {
    expect(measureDropdown(field(rect(600, 640)), 320)).toEqual({ placement: "top", maxHeight: undefined });
  });

  it("measures to the edge of a scroll box, not only to the screen", () => {
    // The screen has 328 px below the field, but the modal body ends at 500.
    const anchor = field(rect(400, 440), rect(40, 500));
    expect(measureDropdown(anchor, 320)).toEqual({ placement: "top", maxHeight: undefined });
  });

  it("stays below and limits the height when the space above is smaller", () => {
    const anchor = field(rect(150, 190), rect(100, 400));
    // Below: 400 - 190 - 4 = 206. Above: 150 - 100 - 4 = 46.
    expect(measureDropdown(anchor, 320)).toEqual({ placement: "bottom", maxHeight: 206 });
  });

  it("limits the height above to the space there, and never to more", () => {
    // Below: 500 - 440 - 4 = 56. Above: 400 - 160 - 4 = 236.
    const anchor = field(rect(400, 440), rect(160, 500));
    expect(measureDropdown(anchor, 320)).toEqual({ placement: "top", maxHeight: 236 });
  });

  it("stays below when the space above is less than the minimum height", () => {
    // Below: 56. Above: 400 - 300 - 4 = 96: more than below, but a part of
    // the dropdown above the scroll box could not be reached.
    const anchor = field(rect(400, 440), rect(300, 500));
    expect(measureDropdown(anchor, 320)).toEqual({ placement: "bottom", maxHeight: 160 });
  });

  it("measures the space above from the positioned wrapper", () => {
    // The wrapper holds a 24 px label above the field. Above: 376 - 160 - 4.
    const anchor = field(rect(400, 440), rect(160, 500));
    const wrapper = document.createElement("div");
    wrapper.getBoundingClientRect = () => rect(376, 440);
    expect(measureDropdown(anchor, 320, wrapper)).toEqual({ placement: "top", maxHeight: 212 });
  });

  it("does not make the dropdown shorter than 160 px", () => {
    const anchor = field(rect(150, 190), rect(100, 300));
    expect(measureDropdown(anchor, 320)).toEqual({ placement: "bottom", maxHeight: 160 });
  });
});
