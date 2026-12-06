"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const MIN_WIDTH = 200;
const MAX_WIDTH = 600;
const DEFAULT_WIDTH = 256;

/**
 * The width of a sidebar that the user drags, kept in localStorage under
 * `storageKey`. `startResize` goes on the handle's mousedown. The width goes
 * to storage one time, when the drag ends: a storage write is synchronous,
 * and a drag has a move event for each pixel.
 */
export function useSidebarResize(storageKey: string) {
  const [width, setWidth] = useState(() => {
    if (typeof window === "undefined") return DEFAULT_WIDTH;
    try {
      const stored = localStorage.getItem(storageKey);
      return stored ? parseInt(stored, 10) : DEFAULT_WIDTH;
    } catch {
      return DEFAULT_WIDTH;
    }
  });
  const [isResizing, setIsResizing] = useState(false);
  // The width of the drag in progress.
  const draggedWidthRef = useRef<number | null>(null);

  const startResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault(); // Prevent text selection from starting
    setIsResizing(true);
  }, []);

  useEffect(() => {
    if (!isResizing) return;
    const handleMouseMove = (e: MouseEvent) => {
      const next = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, e.clientX));
      draggedWidthRef.current = next;
      setWidth(next);
    };
    const handleMouseUp = () => {
      setIsResizing(false);
      const dragged = draggedWidthRef.current;
      draggedWidthRef.current = null;
      if (dragged === null) return;
      try {
        localStorage.setItem(storageKey, dragged.toString());
      } catch {
        // Ignore localStorage errors
      }
    };
    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
    document.body.style.cursor = "ew-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, [isResizing, storageKey]);

  return { width, isResizing, startResize, minWidth: MIN_WIDTH, maxWidth: MAX_WIDTH };
}
