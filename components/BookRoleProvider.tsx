"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useBookChanges } from "@/components/BookChangesProvider";
import { useToast } from "@/components/ui/ToastProvider";
import { useBookId } from "@/hooks/useBookId";
import { apiGet } from "@/lib/api-client";
import { bookMembersUrl, booksUrl, currentUserUrl } from "@/lib/first-requests";
import { roleSatisfies, type BookRole } from "@/lib/book-roles";
import { setTitleBookName } from "@/lib/page-title";
import { UpcomingDaysSaves } from "@/components/settings/UpcomingDaysSettings";
import type { ResponseOf } from "@/types/openapi";

export type BookSummary = { id: number; name: string; upcomingDays: number; userId: number; role?: BookRole };
export type BookMemberSummary = { userId: number; username: string; role: BookRole; createdAt: string };

/**
 * The state of the role load. `loading` is before the first answer. `error`
 * is when no load has succeeded and the last one failed. In both, the role
 * is the least privilege. After one good load the state stays `ready`: a
 * failed refresh keeps the last good role.
 */
export type BookRoleStatus = "loading" | "ready" | "error";

export type BookRoleValue = {
  books: BookSummary[];
  currentBook: BookSummary | null;
  currentUserId: number | null;
  role: BookRole;
  status: BookRoleStatus;
  canWrite: boolean;
  isOwner: boolean;
  members: BookMemberSummary[];
  refresh: () => void;
  /**
   * Puts a book that the server returned after a change into the cache at
   * once, so a reader does not see the old value until the next read ends.
   * Call refresh() after it: a read that started before the change is then
   * dropped.
   */
  applyBook: (book: Pick<BookSummary, "id" | "name" | "upcomingDays">) => void;
  /** The upcoming-days saves in flight. It lives here, in the book layout,
   * because a save continues after the settings page unmounts. */
  upcomingSaves: UpcomingDaysSaves;
};

// Outside a book layout (isolated component tests, non-book pages) the hook
// gives owner access. This decides only which controls show. The server
// enforces every level.
const OUTSIDE_PROVIDER: BookRoleValue = {
  books: [], currentBook: null, currentUserId: null, role: "owner", status: "ready",
  canWrite: true, isOwner: true, members: [], refresh: () => {}, applyBook: () => {},
  upcomingSaves: new UpcomingDaysSaves(),
};

const BookRoleContext = createContext<BookRoleValue>(OUTSIDE_PROVIDER);

export function BookRoleProvider({ children }: { children: ReactNode }) {
  const bookId = useBookId();
  const [books, setBooks] = useState<BookSummary[]>([]);
  const [members, setMembers] = useState<BookMemberSummary[]>([]);
  const [currentUserId, setCurrentUserId] = useState<number | null>(null);
  const [status, setStatus] = useState<BookRoleStatus>("loading");
  const [version, setVersion] = useState(0);
  const [upcomingSaves] = useState(() => new UpcomingDaysSaves());
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const applyBook = useCallback((book: Pick<BookSummary, "id" | "name" | "upcomingDays">) => {
    setBooks((current) => current.map((b) =>
      b.id === book.id ? { ...b, name: book.name, upcomingDays: book.upcomingDays } : b));
  }, []);
  const toast = useToast();
  // True after the first good load of the role.
  const loadedOnce = useRef(false);

  useEffect(() => {
    let active = true;
    // A failed first load shows an error toast, as a failed page load does.
    // It does not give access: the role stays the least privilege until a
    // load succeeds. A refresh keeps the last role while it runs, so the
    // controls do not flicker on each change event. A failed refresh keeps
    // the last good role too. A refresh runs on each return to the tab, and
    // one failure must not hide the write controls: the pages unmount the
    // entry form and close their dialogs when the role drops, and the user
    // loses the entry in progress. The server enforces every level, and the
    // next good load corrects a role that changed.
    let membersErrorShown = false;
    const membersFailed = () => {
      if (!active || membersErrorShown) return;
      membersErrorShown = true;
      toast.error("Could not load the members of this book.");
    };
    const booksRead = apiGet<ResponseOf<"listBooks">>(booksUrl());
    booksRead
      .then((d) => { if (active) { loadedOnce.current = true; setBooks(d); setStatus("ready"); } })
      .catch(() => {
        if (!active || loadedOnce.current) return;
        setStatus("error");
        toast.error("Could not load your role in this book. The controls that change data stay hidden.");
      });
    apiGet<ResponseOf<"listBookMembers">>(bookMembersUrl(bookId))
      .then((d) => { if (active) setMembers(d); })
      .catch(() => {
        // A book that the books list no longer has was deleted (for
        // example from its own settings page). Its members cannot load,
        // and that is not an error to show.
        booksRead.then(
          (list) => { if (list.some((b) => b.id === Number(bookId))) membersFailed(); },
          membersFailed,
        );
      });
    apiGet<ResponseOf<"getMe">>(currentUserUrl())
      .then((d) => { if (active) setCurrentUserId(d.id); })
      .catch(membersFailed);
    return () => { active = false; };
  }, [bookId, version, toast]);

  useBookChanges((change) => {
    if (change.type === "reset" || change.tables.includes("books") || change.tables.includes("book_members")) {
      refresh();
    }
  });

  const value = useMemo<BookRoleValue>(() => {
    const currentBook = books.find((b) => b.id === Number(bookId)) ?? null;
    // Until the role is known, use the least privilege. Controls that change
    // data show only after a successful load. The server enforces every
    // level, so this decides only which controls show.
    const role: BookRole = status === "ready" ? currentBook?.role ?? "viewer" : "viewer";
    return {
      books, currentBook, currentUserId, role, status,
      canWrite: roleSatisfies(role, "write"), isOwner: role === "owner",
      members, refresh, applyBook, upcomingSaves,
    };
  }, [applyBook, upcomingSaves, books, bookId, currentUserId, members, refresh, status]);

  // The document title of each book page has the book name (usePageTitle).
  const currentBookName = value.currentBook?.name ?? null;
  useEffect(() => {
    setTitleBookName(currentBookName);
    return () => setTitleBookName(null);
  }, [currentBookName]);

  return <BookRoleContext.Provider value={value}>{children}</BookRoleContext.Provider>;
}

export function useBookRole(): BookRoleValue {
  return useContext(BookRoleContext);
}
