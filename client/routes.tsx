import type { ComponentType } from "react";
import { createBrowserRouter, type RouteObject } from "react-router";
import RootLayout from "@/app/layout";
import { NotFound } from "./NotFound";
import { RouteError } from "./RouteError";
import { AccountRedirect } from "./AccountRedirect";
import { AppShellFallback } from "./AppShellFallback";
import { prefetchBookPage } from "./prefetch";

/**
 * The route table of the client. Each page is a separate chunk, which loads
 * when a navigation first reaches it. The book layout is lazy too: it brings
 * the WASM core (about 2 MB), which the login and register pages do not need.
 *
 * The pages stay in `app/`, at the paths that the Next router used, so that
 * a page and its route are easy to find together.
 */

type PageModule = { default: ComponentType };

/** A route whose component is the default export of a module that loads on demand. */
function page(load: () => Promise<PageModule>): Pick<RouteObject, "lazy"> {
  return { lazy: async () => ({ Component: (await load()).default }) };
}

/**
 * True after the book layout chunk arrived. Before that, a navigation to a
 * book page waits for the chunk (and the WASM core in it), and the loader of
 * the book route uses the wait to start the data requests of the page. After
 * that, the page code runs at once and asks for its own data.
 */
let bookLayoutLoaded = false;

async function loadBookLayout(): Promise<PageModule> {
  const layout = await import("@/app/b/[bookId]/layout");
  bookLayoutLoaded = true;
  return layout;
}

/** The loader of the book route. It starts requests and does not wait for them. */
export function bookLoader({ request }: { request: Request }): null {
  if (!bookLayoutLoaded) prefetchBookPage(new URL(request.url));
  return null;
}

export const routes: RouteObject[] = [
  {
    Component: RootLayout,
    // While the first page chunk loads, a book page shows the app shell and
    // the other pages show nothing. The body background of index.html shows
    // below it, so the page does not flash.
    HydrateFallback: AppShellFallback,
    // One error page for all routes. A page chunk that is gone after a
    // deploy causes one reload (see stale-chunk.ts). Without this, React
    // Router shows its default "Unexpected Application Error".
    ErrorBoundary: RouteError,
    children: [
      { index: true, ...page(() => import("@/app/page")) },
      { path: "login", ...page(() => import("@/app/login/page")) },
      { path: "register", ...page(() => import("@/app/register/page")) },
      { path: "account", Component: AccountRedirect },
      { path: "settings", ...page(() => import("@/app/settings/page")) },
      { path: "oauth/consent", ...page(() => import("@/app/oauth/consent/page")) },
      {
        id: "book",
        path: "b/:bookId",
        ...page(loadBookLayout),
        // A static loader runs in parallel with `lazy`. It has no data, so
        // it does not run again for a change of the URL.
        loader: bookLoader,
        shouldRevalidate: () => false,
        children: [
          { index: true, ...page(() => import("@/app/b/[bookId]/page")) },
          { path: "accounts", ...page(() => import("@/app/b/[bookId]/accounts/page")) },
          { path: "payees", ...page(() => import("@/app/b/[bookId]/payees/page")) },
          { path: "payees/:id", ...page(() => import("@/app/b/[bookId]/payees/[id]/page")) },
          { path: "recurring", ...page(() => import("@/app/b/[bookId]/recurring/page")) },
          { path: "recurring/:id", ...page(() => import("@/app/b/[bookId]/recurring/[id]/page")) },
          { path: "reports", ...page(() => import("@/app/b/[bookId]/reports/page")) },
          {
            path: "reports/income-statement",
            ...page(() => import("@/app/b/[bookId]/reports/income-statement/page")),
          },
          {
            path: "reports/realized-gains",
            ...page(() => import("@/app/b/[bookId]/reports/realized-gains/page")),
          },
          { path: "settings", ...page(() => import("@/app/b/[bookId]/settings/page")) },
          { path: "search", ...page(() => import("@/app/b/[bookId]/search/page")) },
          { path: "securities", ...page(() => import("@/app/b/[bookId]/securities/page")) },
          { path: "securities/:id", ...page(() => import("@/app/b/[bookId]/securities/[id]/page")) },
          { path: "sync", ...page(() => import("@/app/b/[bookId]/sync/page")) },
          { path: "sync/tokens", ...page(() => import("@/app/b/[bookId]/sync/tokens/page")) },
          { path: "transactions", ...page(() => import("@/app/b/[bookId]/transactions/page")) },
        ],
      },
      { path: "*", Component: NotFound },
    ],
  },
];

export const router = createBrowserRouter(routes);
