import { useEffect, useRef } from "react";
import { Outlet, ScrollRestoration, useLocation, useMatches, useNavigationType } from "react-router";
import { ThemeProvider } from "@/components/ThemeProvider";
import { ToastProvider } from "@/components/ui/ToastProvider";
import { ConfirmProvider } from "@/components/ui/ConfirmProvider";
import { UpdateBanner } from "@/client/UpdateBanner";

/**
 * The root route of `client/routes.tsx`. The document head, the theme script
 * and the body classes are in `index.html`.
 */
export default function RootLayout() {
  const { pathname } = useLocation();
  const navigation = useNavigationType();
  const previous = useRef(pathname);
  const inBook = useMatches().some((match) => match.id === "book");

  useEffect(() => {
    const changed = previous.current !== pathname;
    previous.current = pathname;
    if (!changed || navigation === "POP") return;
    const main = document.getElementById("main-content");
    if (main && !main.contains(document.activeElement) && !document.activeElement?.closest('[aria-modal="true"]')) {
      main.focus({ preventScroll: true });
    }
  }, [pathname, navigation]);

  return (
    <>
      <ThemeProvider>
        <ToastProvider>
          <ConfirmProvider>
            {inBook ? <Outlet /> : <main id="main-content" tabIndex={-1}><Outlet /></main>}
            <UpdateBanner />
          </ConfirmProvider>
        </ToastProvider>
      </ThemeProvider>
      {/* A navigation goes to the top of the page, and Back and Forward
          restore the position, as with the Next router. */}
      <ScrollRestoration />
    </>
  );
}
