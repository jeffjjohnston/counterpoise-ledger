"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { ConfirmModal } from "@/components/ui/ConfirmModal";
import { usePathname, useSearchParams } from "@/lib/navigation";

export interface ConfirmOptions {
  title: string;
  body: ReactNode;
  confirmLabel: string;
  variant?: "danger" | "primary";
}

/** Opens a confirmation and gives true when the user confirms. */
export type Confirm = (options: ConfirmOptions) => Promise<boolean>;

/**
 * The confirmation outside a ConfirmProvider: the browser's own dialog. The
 * provider wraps the whole app (app/layout.tsx), so only a test that renders
 * a component bare gets it, and such a test can stub `window.confirm`.
 */
const nativeConfirm: Confirm = (options) =>
  Promise.resolve(window.confirm(typeof options.body === "string" ? options.body : options.title));

const ConfirmContext = createContext<Confirm>(nativeConfirm);

/**
 * `const confirm = useConfirm(); if (!(await confirm({...}))) return;`
 * in place of `window.confirm`, with the app's ConfirmModal. A native
 * confirm ignores the theme and cannot format what it is about to destroy.
 */
export function useConfirm(): Confirm {
  return useContext(ConfirmContext);
}

type Pending = ConfirmOptions & { resolve: (confirmed: boolean) => void };

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const pendingRef = useRef<Pending | null>(null);

  const confirm = useCallback<Confirm>(
    (options) =>
      new Promise<boolean>((resolve) => {
        // A second request while one is open cancels the first.
        pendingRef.current?.resolve(false);
        const next = { ...options, resolve };
        pendingRef.current = next;
        setPending(next);
      }),
    []
  );

  const settle = useCallback((confirmed: boolean) => {
    const current = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    current?.resolve(confirmed);
  }, []);

  // A native confirm blocked the page; this dialog does not. Back or a link
  // can change the page while it is open, and the page that asked is gone
  // then. Its question is cancelled, so that a click cannot delete a record
  // from a page that the user has left.
  const location = `${usePathname()}?${useSearchParams().toString()}`;
  useEffect(() => {
    settle(false);
  }, [location, settle]);

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {/* After the children, so that it paints over a Modal that is open. */}
      <ConfirmModal
        isOpen={pending !== null}
        title={pending?.title ?? ""}
        body={pending?.body ?? null}
        confirmLabel={pending?.confirmLabel ?? "OK"}
        variant={pending?.variant ?? "danger"}
        onConfirm={() => settle(true)}
        onClose={() => settle(false)}
      />
    </ConfirmContext.Provider>
  );
}
