"use client";

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { ToastHostContext } from "./ToastHost";
import { Toast, type ToastAction, type ToastVariant } from "@/components/ui/Toast";

interface ToastApi {
  clear: () => void;
  error: (message: string) => void;
  /** With an action (Undo), the toast stays longer, so the user can reach it. */
  success: (message: string, action?: ToastAction) => void;
}

interface ToastItem {
  id: number;
  message: string;
  variant: ToastVariant;
  action?: ToastAction;
}

const SUCCESS_DURATION_MS = 2000;
/** A toast with a button (Undo) stays long enough to reach the button. */
const ACTION_DURATION_MS = 8000;

// A no-op default rather than null, matching KeyboardShortcutProvider: the
// provider wraps the whole app, so the only callers outside it are tests that
// render a component bare. Throwing would break ~14 of them for no safety
// gain. The real risk — the provider not being mounted — is covered by the
// root-layout test below.
const ToastContext = createContext<ToastApi>({
  clear: () => {},
  error: () => {},
  success: () => {},
});

export function useToast(): ToastApi {
  return useContext(ToastContext);
}

// A dedicated item component so each toast's onDismiss closure has a stable
// identity across ToastProvider re-renders. Toast's useEffect depends on
// onDismiss; an inline `() => dismiss(t.id)` in ToastProvider's render would
// be a fresh function every render, tearing down and restarting every other
// visible toast's setTimeout whenever any toast is pushed or dismissed.
// `dismiss` is useCallback-stable and `id` never changes for a given item,
// so useCallback here is stable across unrelated re-renders.
function ToastStackItem({
  id,
  message,
  variant,
  action,
  duration,
  onDismiss,
}: {
  id: number;
  message: string;
  variant: ToastVariant;
  action?: ToastAction;
  duration: number;
  onDismiss: (id: number) => void;
}) {
  const handleDismiss = useCallback(() => onDismiss(id), [onDismiss, id]);
  return (
    <Toast
      message={message}
      action={action}
      variant={variant}
      isVisible
      duration={duration}
      onDismiss={handleDismiss}
    />
  );
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(0);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const push = useCallback((message: string, variant: ToastVariant, action?: ToastAction) => {
    const id = nextId.current++;
    setToasts((prev) => {
      if (variant === "error" && prev.some(t => t.variant === "error" && t.message === message)) return prev;
      return [...prev, { id, message, variant, action }];
    });
  }, []);

  const api = useMemo<ToastApi>(
    () => ({
      clear: () => setToasts([]),
      error: (message: string) => push(message, "error"),
      success: (message: string, action?: ToastAction) => push(message, "success", action),
    }),
    [push]
  );

  const [hosts, setHosts] = useState<HTMLDivElement[]>([]);
  const register = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    setHosts(prev => [...prev, node]);
    return () => setHosts(prev => prev.filter(host => host !== node));
  }, []);
  const host = hosts.at(-1);
  const stack = (
    <div
      role="region"
      aria-label="Notifications"
      className="fixed bottom-6 left-1/2 -translate-x-1/2 z-60 max-h-[50dvh] w-max max-w-[95vw] overflow-y-auto"
    >
      {(["error", "success"] as const).map(variant => (
        <div
          key={variant}
          aria-live={variant === "error" ? "assertive" : "polite"}
          aria-atomic="false"
          className="flex flex-col items-center gap-2"
        >
          {toasts.filter(t => t.variant === variant).map(t => (
            <ToastStackItem
              key={t.id}
              id={t.id}
              message={t.message}
              variant={t.variant}
              action={t.action}
              duration={t.action ? ACTION_DURATION_MS : SUCCESS_DURATION_MS}
              onDismiss={dismiss}
            />
          ))}
        </div>
      ))}
    </div>
  );
  return (
    <ToastContext.Provider value={api}>
      <ToastHostContext.Provider value={register}>{children}</ToastHostContext.Provider>
      {host ? createPortal(stack, host) : stack}
    </ToastContext.Provider>
  );
}
