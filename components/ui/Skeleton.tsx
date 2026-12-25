"use client";

import { cn } from "@/lib/utils";
import type { HTMLAttributes } from "react";

/**
 * One placeholder shape. Put it in a `LoadingRegion`, which tells assistive
 * technology what is loading and hides the shapes from it. The `skeleton`
 * class is the hook of the forced colors rule in app/globals.css: forced
 * colors drops the background, and the shape would disappear.
 */
export function Skeleton({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("skeleton animate-pulse rounded bg-surface-tertiary", className)}
      {...props}
    />
  );
}
