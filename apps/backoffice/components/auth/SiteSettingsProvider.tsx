"use client";

import type { PublicSiteDto } from "@ebay-order-management/shared";
import { createContext, useContext } from "react";

const SiteSettingsContext = createContext<PublicSiteDto | null>(null);

/** Hands the server-loaded platform settings (brand name, logo) to the sign-in pages. */
export default function SiteSettingsProvider({ value, children }: { value: PublicSiteDto | null; children: React.ReactNode }) {
  return <SiteSettingsContext.Provider value={value}>{children}</SiteSettingsContext.Provider>;
}

/** The brand name set on /settings; "Backoffice" when the API couldn't be reached. */
export function useBrand(): { brandName: string; logoUrl: string | null } {
  const site = useContext(SiteSettingsContext);
  return { brandName: site?.brandName || "Backoffice", logoUrl: site?.logoUrl ?? null };
}
