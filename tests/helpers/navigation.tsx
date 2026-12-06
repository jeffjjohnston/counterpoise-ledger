import { vi } from "vitest";
import { useMemo, useSyncExternalStore } from "react";
import type * as Navigation from "@/lib/navigation";

type NavigationModule = typeof Navigation;

/**
 * A full mock of `@/lib/navigation`. `vi.mock` needs each export that the
 * component under test uses, so the defaults supply all of them. Give only
 * the exports that the test cares about:
 *
 * ```ts
 * vi.mock("@/lib/navigation", async () =>
 *   (await import("@/tests/helpers/navigation")).mockNavigation({
 *     useParams: () => ({ bookId: "1" }),
 *   })
 * );
 * ```
 *
 * `vi.mock` factories are hoisted above the imports, so the factory must
 * import this helper itself.
 */
export function mockNavigation(
  overrides: Partial<Record<keyof NavigationModule, unknown>> = {}
): NavigationModule {
  return {
    Link: ({ href, children, ...props }) => (
      <a href={href} {...props}>
        {children}
      </a>
    ),
    useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
    usePathname: () => "/",
    useParams: (() => ({})) as NavigationModule["useParams"],
    useSearchParams: () => new URLSearchParams(),
    // A test gives plain functions and vi.fn() mocks, which do not match the
    // generic signatures.
    ...(overrides as Partial<NavigationModule>),
  };
}

/**
 * `useRouter`, `usePathname` and `useSearchParams` over one location in
 * memory, for a page that keeps its state in the URL (`lib/url-state.ts`):
 * `push` and `replace` change it, and the components that read it render
 * again.
 *
 * ```ts
 * vi.mock("@/lib/navigation", async () => {
 *   const nav = await import("@/tests/helpers/navigation");
 *   return nav.mockNavigation({ ...nav.memoryLocation("/b/1/reports"), useParams: () => ({ bookId: "1" }) });
 * });
 * ```
 */
export function memoryLocation(initial: string) {
  let href = initial;
  const listeners = new Set<() => void>();
  const go = (next: string) => {
    href = next;
    for (const listener of listeners) listener();
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const current = () => href;
  const router = { push: vi.fn(go), replace: vi.fn(go) };
  return {
    useRouter: () => router,
    usePathname: () => useSyncExternalStore(subscribe, current).split("?")[0],
    useSearchParams: () => {
      const value = useSyncExternalStore(subscribe, current);
      return useMemo(() => new URLSearchParams(value.split("?")[1] ?? ""), [value]);
    },
    /** Sets the location, for a test that starts from a URL or resets it. */
    reset: (next: string) => go(next),
  };
}
