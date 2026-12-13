import { Outlet } from "react-router";
import { BookChangesProvider } from "@/components/BookChangesProvider";
import { BookAccountsProvider } from "@/components/BookAccountsProvider";
import { BookRoleProvider } from "@/components/BookRoleProvider";
import { BookNavbar } from "@/components/layout/BookNavbar";
import { KeyboardShortcutProvider } from "@/components/KeyboardShortcutProvider";
import { KeyboardShortcutOverlay } from "@/components/ui/KeyboardShortcutOverlay";
import { WebMcpTools } from "@/components/WebMcpTools";

/** The layout route of `/b/:bookId` in `client/routes.tsx`. */
export default function BookLayout() {
  return (
    <KeyboardShortcutProvider>
      <WebMcpTools />
      <BookChangesProvider>
        <BookRoleProvider>
          <BookAccountsProvider>
            <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-surface-elevated focus:px-3 focus:py-2 focus:shadow-lg">
              Skip to main content
            </a>
            <BookNavbar />
            <main id="main-content" tabIndex={-1}>
              <Outlet />
            </main>
          </BookAccountsProvider>
        </BookRoleProvider>
      </BookChangesProvider>
      <KeyboardShortcutOverlay />
    </KeyboardShortcutProvider>
  );
}
