"use client";

import { useState, useEffect } from "react";

const MOBILE_BREAKPOINT = 1024; // matches Tailwind lg:

const QUERY = `(max-width: ${MOBILE_BREAKPOINT - 1}px)`;

/** The query's answer now. The client has no server render, so the first
 * render can read it: a phone then never builds the desktop table first. */
function matchesNow(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(QUERY).matches
    : false;
}

export function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = useState(matchesNow);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;

    const mql = window.matchMedia(QUERY);
    const onChange = (e: MediaQueryListEvent | MediaQueryList) => {
      setIsMobile(e.matches);
    };
    onChange(mql);
    mql.addEventListener("change", onChange as (e: MediaQueryListEvent) => void);
    return () => mql.removeEventListener("change", onChange as (e: MediaQueryListEvent) => void);
  }, []);

  return isMobile;
}
