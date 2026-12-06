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
            <BookNavbar />
            <main>
              <Outlet />
            </main>
          </BookAccountsProvider>
        </BookRoleProvider>
      </BookChangesProvider>
      <KeyboardShortcutOverlay />
    </KeyboardShortcutProvider>
  );
}
