import type { PublicSiteDto } from "@ebay-order-management/shared";
import { cache } from "react";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

/**
 * The platform settings (favicon/logo for the tab icon) from GET /public/site: cached by Next for 60 s, and pages
 * re-render at most every 60 s (app/layout.tsx). Null when the API can't be reached; a failed fetch isn't cached.
 *
 * It used to fetch with `cache: "no-store"`, which Next refuses while prerendering a static page ("Dynamic server
 * usage"); that error was caught here too, so static pages never got the favicon.
 */
export const getSiteSettings = cache(async (): Promise<PublicSiteDto | null> => {
  try {
    const res = await fetch(`${API_URL}/public/site`, { next: { revalidate: 60 }, signal: AbortSignal.timeout(3000) });
    return res.ok ? ((await res.json()) as PublicSiteDto) : null;
  } catch (err) {
    // Next's own signals (e.g. dynamic rendering) must reach Next, not turn into "no settings".
    if (err && typeof err === "object" && "digest" in err) throw err;
    return null;
  }
});
