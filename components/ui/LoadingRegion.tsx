"use client";

import { useEffect, useState, type ReactNode } from "react";

/** How long the status element stays empty before it gets its text. */
export const LOADING_ANNOUNCE_DELAY_MS = 100;

interface LoadingRegionProps {
  /** What a screen reader hears, such as "Loading accounts". */
  label: string;
  className?: string;
  children: ReactNode;
  [key: `data-${string}`]: string | undefined;
}

/**
 * The container of a loading placeholder. The container is busy, inert and
 * hidden from assistive technology: its shapes are empty and say nothing. A
 * status element before it says what is loading instead.
 *
 * The status element is rendered empty and gets its text a moment later: a
 * live region reads a change, and text that arrives with the element is not
 * read. The region unmounts with the placeholder, so its text goes with it.
 */
export function LoadingRegion({ label, className, children, ...rest }: LoadingRegionProps) {
  const [message, setMessage] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setMessage(label), LOADING_ANNOUNCE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [label]);
  return (
    <>
      <p role="status" className="sr-only">
        {message}
      </p>
      <div aria-busy="true" aria-hidden="true" inert className={className} {...rest}>
        {children}
      </div>
    </>
  );
}
