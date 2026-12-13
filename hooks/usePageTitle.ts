import { useEffect, useSyncExternalStore } from "react";
import { getTitleBookName, pageTitle, subscribeTitleBookName } from "@/lib/page-title";

/**
 * Sets the document title while a page is mounted. Each page calls it once,
 * with the same name as its main heading. A page that waits for the name (an
 * account, a payee) gives `undefined` until it has one; the title is then the
 * book name. Without this, each route has the same title, and a screen reader
 * announces no page change (WCAG 2.4.2).
 *
 * The book name comes from `lib/page-title.ts`, where the book layout puts
 * it, and not from the book context: this hook is also in the login page.
 *
 * The effect does not put the base title back on unmount. The next page sets
 * its own title, and a reset between the two is one more title change for a
 * screen reader to announce.
 */
export function usePageTitle(pageName: string | null | undefined): void {
  const bookName = useSyncExternalStore(subscribeTitleBookName, getTitleBookName, getTitleBookName);
  const title = pageTitle(pageName, bookName);
  useEffect(() => {
    document.title = title;
  }, [title]);
}
