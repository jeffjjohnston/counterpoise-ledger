"use client";

import { SettingsPage } from "@/components/settings/SettingsPage";
import { usePageTitle } from "@/hooks/usePageTitle";

/** `/settings`: the account and device settings, outside a book. */
export default function Page() {
  usePageTitle("Settings");
  return <SettingsPage />;
}
