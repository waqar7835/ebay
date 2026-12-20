import type { PublicSiteDto } from "@ebay-order-management/shared";
import { cache } from "react";
import { DEFAULT_SITE } from "./brand";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

/**
 * Server-side read of the public site settings (brand name, logo, favicon, contact details) from the backend: cached by
 * Next for 60 s, and pages re-render at most every 60 s (app/layout.tsx), so a change in the backoffice shows within
 * about two minutes. Falls back to DEFAULT_SITE when the API is unreachable (e.g. a build without a backend); a failed
 * fetch isn't cached, so the next render tries again.
 *
 * It used to fetch with `cache: "no-store"`, which Next refuses while prerendering a static page ("Dynamic server
 * usage"); that error was caught here too, so every static page always showed DEFAULT_SITE ("OrderSplit").
 */
export const getSiteSettings = cache(async (): Promise<PublicSiteDto> => {
  try {
    const res = await fetch(`${API_URL}/public/site`, { next: { revalidate: 60 }, signal: AbortSignal.timeout(3000) });
    if (!res.ok) return DEFAULT_SITE;
    return { ...DEFAULT_SITE, ...((await res.json()) as PublicSiteDto) };
  } catch (err) {
    // Next's own signals (e.g. dynamic rendering) must reach Next, not turn into the fallback.
    if (err && typeof err === "object" && "digest" in err) throw err;
    return DEFAULT_SITE;
  }
});
