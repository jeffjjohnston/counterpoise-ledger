/**
 * IME composition and key handlers.
 *
 * A user who types Japanese, Chinese or Korean composes text with an Input
 * Method Editor. Enter confirms a candidate, Escape cancels the composition
 * and the arrow keys move through the candidates. A `keydown` handler that
 * acts on one of those keys must first ask if the key belongs to the IME.
 * If it does not ask, Enter saves a name that is not complete.
 *
 * A shortcut with a modifier (Cmd+Enter, Alt+Enter) needs no check.
 */

/** The parts of a DOM `KeyboardEvent` or a React keyboard event that the check reads. */
interface KeyEventLike {
  keyCode: number;
  isComposing?: boolean;
  nativeEvent?: { isComposing?: boolean };
}

/** The key code that a browser reports for a key that the IME handles. */
const IME_KEY_CODE = 229;

/**
 * True when the key belongs to an IME composition.
 *
 * `isComposing` is not sufficient. Safari sends `compositionend` before the
 * Enter that confirms the candidate (WebKit bug 165004), so `isComposing` is
 * false on that Enter. Its key code is still 229, and a plain Enter is 13.
 */
export function isImeComposing(event: KeyEventLike): boolean {
  return (
    event.isComposing === true ||
    event.nativeEvent?.isComposing === true ||
    event.keyCode === IME_KEY_CODE
  );
}
