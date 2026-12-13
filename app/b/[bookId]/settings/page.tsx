"use client";

import { SettingsPage } from "@/components/settings/SettingsPage";
import { useBookId } from "@/hooks/useBookId";
import { usePageTitle } from "@/hooks/usePageTitle";

/** `/b/:bookId/settings`: the book, account and device settings. */
export default function Page() {
  usePageTitle("Settings");
  const bookId = useBookId();
  return <SettingsPage bookId={bookId} />;
}
