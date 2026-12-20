import "@/styles/auth.css";
import SiteSettingsProvider from "@/components/auth/SiteSettingsProvider";
import AuthShell from "@/components/auth/AuthShell";
import { bricolage } from "@/lib/fonts";
import { getSiteSettings } from "@/lib/siteSettings";

/** Sign-in pages (login, forgot / reset password, accept invite): the public site's look, with the platform's brand. */
export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const site = await getSiteSettings();
  return (
    <SiteSettingsProvider value={site}>
      <div className={`site ${bricolage.variable}`}>
        <AuthShell>{children}</AuthShell>
      </div>
    </SiteSettingsProvider>
  );
}
