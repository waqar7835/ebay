import type { Metadata } from "next";
import { Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";
import AntdProvider from "@/components/AntdProvider";
import { mediaUrl } from "@/lib/api";
import { getSiteSettings } from "@/lib/siteSettings";

/** Re-render pages at most every 60 s, so a favicon / logo changed on /settings shows without a redeploy. */
export const revalidate = 60;

const jakarta = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--font-jakarta" });

export async function generateMetadata(): Promise<Metadata> {
  const site = await getSiteSettings();
  // The platform favicon, else the platform logo (set on /settings).
  const icon = mediaUrl(site?.faviconUrl ?? site?.logoUrl);
  return {
    // The brand name set on /settings, like the public site.
    title: `${site?.brandName || "Platform"} Backoffice`,
    description: `Platform backoffice${site?.brandName ? ` for ${site.brandName}` : ""}`,
    ...(icon ? { icons: { icon } } : {}),
  };
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={jakarta.variable}>
      <body>
        <AntdProvider>{children}</AntdProvider>
      </body>
    </html>
  );
}
