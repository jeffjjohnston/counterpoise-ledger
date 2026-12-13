"use client";

import { useRef } from "react";

/**
 * The handlers of a backdrop that closes its dialog on a press.
 *
 * A `click` goes to the nearest common ancestor of the element where the
 * pointer went down and the element where it came up. A drag that starts in
 * the dialog (to select the text of a field) and ends on the backdrop thus
 * gives a click whose target is the backdrop. That click must not close the
 * dialog: only a press that also started on the backdrop does.
 *
 * Spread the result on the backdrop element.
 */
export function useBackdropDismiss(onDismiss: () => void) {
  const pressStartedInside = useRef(false);
  return {
    onPointerDown: (e: React.PointerEvent) => {
      pressStartedInside.current = e.target !== e.currentTarget;
    },
    onClick: (e: React.MouseEvent) => {
      const startedInside = pressStartedInside.current;
      pressStartedInside.current = false;
      if (e.target === e.currentTarget && !startedInside) onDismiss();
    },
  };
}
