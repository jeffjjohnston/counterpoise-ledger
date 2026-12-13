import { useLocation } from "react-router";
import { Skeleton } from "@/components/ui/Skeleton";

/** True when the path is below the book layout (`/b/:bookId`). */
export function isBookPath(pathname: string): boolean {
  return /^\/b\/[^/]+/.test(pathname);
}

/**
 * The page that shows while the first route chunk loads. The router renders
 * it in place of the root layout, so no provider of the app is available
 * here: it must not use a context hook of the app. The router's own hooks work.
 *
 * A book page waits for the book layout chunk, and that chunk brings the
 * WASM core. On a slow connection that takes seconds. This shell puts a bar
 * with the size of the navbar and a placeholder for the content on screen
 * before the chunk arrives. The other pages have small chunks and show
 * nothing, as before: a shell there would only flash.
 *
 * The bar has the height and the classes of the `nav` in `BookNavbar`.
 * Change them together, or the page moves when the layout replaces the shell.
 */
export function AppShellFallback() {
  const { pathname } = useLocation();
  if (!isBookPath(pathname)) return null;
  // The theme script in index.html sets this class before the first paint.
  const dark = document.documentElement.classList.contains("dark");
  const logoSrc = dark ? "/favicon-dark-64x64.png" : "/favicon-64x64.png";
  return (
    <div role="status" aria-busy="true">
      <span className="sr-only">Loading</span>
      <div className="h-14 lg:h-16 bg-surface border-b border-border" aria-hidden="true">
        <div className="h-full px-4 sm:px-6 lg:px-8">
          <div className="flex items-center gap-2 h-full">
            <img src={logoSrc} alt="" className="w-7 h-7 lg:w-8 lg:h-8" />
            <span className="text-lg lg:text-xl font-bold text-fg hidden sm:inline">Counterpoise</span>
            <Skeleton className="ml-2 sm:ml-4 h-8 w-28" />
          </div>
        </div>
      </div>
      <div className="px-4 sm:px-6 lg:px-8 py-6 space-y-3" aria-hidden="true">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </div>
    </div>
  );
}
