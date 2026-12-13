/**
 * Where a dropdown (an autocomplete list, the calendar) opens: below its
 * field, or above it when the space below is too small.
 *
 * The dropdown is an absolute child of its field, so each scroll container
 * above it clips it. The modal body is such a container: a list that opens
 * below the last field of a modal goes below the visible part, and the user
 * must scroll the modal to see the options. The space is thus measured to the
 * nearest clip edges, not only to the edges of the screen.
 */

export type DropdownPlacement = "bottom" | "top";

export interface DropdownMeasure {
  placement: DropdownPlacement;
  /** A limit for the height, when the dropdown does not fit on the side it opens on. */
  maxHeight: number | undefined;
}

/** The distance between the field and the dropdown (`mt-1`, `mb-1`). */
const GAP = 4;
/** A list is never made shorter than this; it scrolls instead. */
const MIN_HEIGHT = 160;

const CLIPS = new Set(["auto", "scroll", "hidden", "clip"]);

/**
 * @param anchor The field. A dropdown that opens below starts at its bottom edge.
 * @param wanted The height that the dropdown has when nothing limits it.
 * @param topAnchor The element whose top edge a dropdown that opens above
 *   ends at. It is the positioned wrapper (`bottom-full`), which can also
 *   hold a label above the field. The default is `anchor`.
 */
export function measureDropdown(
  anchor: HTMLElement,
  wanted: number,
  topAnchor: Element = anchor
): DropdownMeasure {
  const box = anchor.getBoundingClientRect();
  const topEdge = topAnchor.getBoundingClientRect().top;
  let top = 0;
  let bottom = window.innerHeight;
  for (let el = anchor.parentElement; el; el = el.parentElement) {
    // The overflow of `body` and `html` applies to the screen, not to a box.
    if (el === document.body || el === document.documentElement) break;
    if (!CLIPS.has(getComputedStyle(el).overflowY)) continue;
    const clip = el.getBoundingClientRect();
    if (clip.height === 0) continue;
    top = Math.max(top, clip.top);
    bottom = Math.min(bottom, clip.bottom);
  }
  const below = bottom - box.bottom - GAP;
  const above = topEdge - top - GAP;
  // A part that goes below a scroll container can be reached with a scroll.
  // A part that goes above its top edge cannot. A dropdown thus opens above
  // only when the space there holds it, or holds the minimum height, and its
  // height limit above is never more than that space.
  const opensAbove = wanted > below && above > below && above >= Math.min(wanted, MIN_HEIGHT);
  if (opensAbove) {
    return { placement: "top", maxHeight: wanted > above ? Math.floor(above) : undefined };
  }
  return {
    placement: "bottom",
    maxHeight: wanted > below ? Math.max(MIN_HEIGHT, Math.floor(below)) : undefined,
  };
}
