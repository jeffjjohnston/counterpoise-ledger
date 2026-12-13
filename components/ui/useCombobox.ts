"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { measureDropdown, type DropdownMeasure } from "@/lib/dropdown-placement";
import { isImeComposing } from "@/lib/ime";

/**
 * The shared behavior of the Account, Payee and Security autocompletes: an
 * input with a list that opens below it (the ARIA combobox pattern, as in
 * DateInput).
 *
 * - The list opens above the input when the space below is too small: see
 *   `lib/dropdown-placement.ts`. The component reads `placement` for its
 *   classes; `listboxProps` carries the height limit.
 *
 * - Focus stays in the input. The input names the highlighted option with
 *   `aria-activedescendant`; each option has `tabIndex={-1}`, so Tab goes to
 *   the next field, not into the list, and a mouse press on an option does
 *   not take the focus from the input.
 * - The highlighted option scrolls into view.
 * - A blur closes the list after a short delay; focus that comes back in the
 *   delay cancels it. A press outside the input and the list closes it.
 *
 * The component keeps its own search text and calls `onClose` to reset it.
 */
/** The `max-h-80` of the lists, in px. */
const LIST_MAX_HEIGHT = 320;
const BELOW: DropdownMeasure = { placement: "bottom", maxHeight: undefined };

export function useCombobox<T>({
  items,
  onSelect,
  onClose,
}: {
  /** The options in list order, which is also the keyboard order. */
  items: readonly T[];
  onSelect: (item: T) => void;
  /** Called each time the list closes without a selection, and after one. */
  onClose?: () => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  const baseId = useId();
  const listboxId = `${baseId}-listbox`;
  const optionId = (index: number) => `${baseId}-option-${index}`;

  // Callback refs, not ref objects: the component reads this hook's result
  // while it renders, and a ref object in it may not be read then.
  const setInputElement = useCallback((element: HTMLInputElement | null) => {
    inputRef.current = element;
  }, []);
  const setListElement = useCallback((element: HTMLDivElement | null) => {
    listRef.current = element;
  }, []);

  const close = useCallback(() => {
    setIsOpen(false);
    onCloseRef.current?.();
  }, []);

  const cancelBlur = () => {
    if (blurTimer.current) {
      clearTimeout(blurTimer.current);
      blurTimer.current = null;
    }
  };

  useEffect(() => cancelBlur, []);

  useEffect(() => {
    const handlePress = (event: MouseEvent) => {
      const target = event.target as Node;
      if (inputRef.current?.contains(target) || listRef.current?.contains(target)) return;
      if (listRef.current) close();
    };
    document.addEventListener("mousedown", handlePress);
    return () => document.removeEventListener("mousedown", handlePress);
  }, [close]);

  // Below the input, or above it when the list does not fit below. The
  // layout effect runs before the paint, so the list never shows in the
  // wrong place. `scrollHeight` is the height of all options, which a height
  // limit from an earlier measure does not change.
  const [measure, setMeasure] = useState<DropdownMeasure>(BELOW);
  useLayoutEffect(() => {
    const input = inputRef.current;
    const list = listRef.current;
    if (!isOpen || !input || !list) return;
    // A list that opens above is `bottom-full` of its positioned wrapper,
    // which also holds the label: the space above is measured from there.
    const next = measureDropdown(
      input,
      Math.min(list.scrollHeight, LIST_MAX_HEIGHT),
      list.offsetParent ?? input
    );
    setMeasure((prev) =>
      prev.placement === next.placement && prev.maxHeight === next.maxHeight ? prev : next
    );
  }, [isOpen, items.length]);

  // The highlighted option stays visible while the keyboard moves it.
  useEffect(() => {
    if (!isOpen) return;
    const option = listRef.current?.querySelector<HTMLElement>(`[id="${optionId(highlightedIndex)}"]`);
    // jsdom has no scrollIntoView.
    option?.scrollIntoView?.({ block: "nearest" });
    // optionId depends only on baseId, which does not change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, highlightedIndex]);

  const select = (item: T) => {
    onSelect(item);
    close();
  };

  const highlighted = isOpen && highlightedIndex < items.length ? highlightedIndex : -1;

  const onKeyDown = (e: React.KeyboardEvent) => {
    // The key belongs to the IME: its Enter confirms a candidate and its
    // arrow keys move through the candidates. The Enter must not go on to
    // submit the form. Typing opens the list through the change handler.
    if (isImeComposing(e)) {
      if (e.key === "Enter") e.preventDefault();
      return;
    }
    if (!isOpen && e.key !== "Escape") {
      setIsOpen(true);
      return;
    }
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setHighlightedIndex((prev) => (prev < items.length - 1 ? prev + 1 : prev));
        break;
      case "ArrowUp":
        e.preventDefault();
        setHighlightedIndex((prev) => (prev > 0 ? prev - 1 : 0));
        break;
      case "Enter":
        if (e.metaKey || e.ctrlKey) {
          // The form's save shortcut: the list closes, the key goes on.
          close();
          return;
        }
        e.preventDefault();
        if (items[highlightedIndex] !== undefined) select(items[highlightedIndex]);
        break;
      case "Escape":
        // With the list closed, the key is not used here: it goes on to the
        // modal, which reads `defaultPrevented`.
        if (!isOpen) return;
        e.preventDefault();
        close();
        break;
    }
  };

  return {
    isOpen,
    open: () => setIsOpen(true),
    close,
    highlightedIndex,
    setHighlightedIndex,
    select,
    /** "top" when the list opens above the input: `bottom-full mb-1`, else `mt-1`. */
    placement: measure.placement,
    /** The ref of the input. A component with its own ref calls it from that one. */
    setInputElement,
    /** Spread on the input; compose `onFocus`, `onBlur` and `onKeyDown` with the component's own. */
    inputProps: {
      role: "combobox" as const,
      "aria-autocomplete": "list" as const,
      "aria-expanded": isOpen,
      "aria-controls": isOpen ? listboxId : undefined,
      "aria-activedescendant": highlighted >= 0 ? optionId(highlighted) : undefined,
      onKeyDown,
      onFocus: () => {
        cancelBlur();
        setIsOpen(true);
      },
      // A pick keeps the focus in the input, so a click on it gets no focus
      // event: the click itself opens the list again.
      onClick: () => setIsOpen(true),
      onBlur: () => {
        // A short delay, so that a click on the clear button lands first.
        blurTimer.current = setTimeout(() => {
          blurTimer.current = null;
          close();
        }, 200);
      },
    },
    /** Spread on the element that holds the options. */
    listboxProps: {
      ref: setListElement,
      id: listboxId,
      role: "listbox" as const,
      "data-placement": measure.placement,
      style: measure.maxHeight === undefined ? undefined : { maxHeight: measure.maxHeight },
      // A press in the list (a group heading, the scroll bar) keeps the focus
      // in the input.
      onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
    },
    /**
     * Spread on the option at `index` of `items`. `aria-selected` marks the
     * highlighted option, the one that Enter picks (the ARIA combobox
     * pattern); the component shows the current value with its own style.
     */
    optionProps: (index: number) => ({
      id: optionId(index),
      role: "option" as const,
      type: "button" as const,
      tabIndex: -1,
      "aria-selected": index === highlighted,
      onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
      onMouseEnter: () => setHighlightedIndex(index),
      onClick: () => select(items[index]),
    }),
  };
}
