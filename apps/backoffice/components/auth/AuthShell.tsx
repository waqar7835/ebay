"use client";

import { ConfigProvider } from "antd";
import BrandLogo from "./BrandLogo";
import { useBrand } from "./SiteSettingsProvider";

/** antd tokens of the public site's sign-in pages: ink primary, larger and rounder controls. */
const AUTH_THEME = {
  token: {
    colorPrimary: "#151827",
    colorLink: "#151827",
    colorText: "#151827",
    colorTextPlaceholder: "#9a9eb2",
    colorBorder: "#e6e7ef",
    borderRadius: 12,
    controlHeight: 44,
    fontSize: 15,
    fontFamily: "var(--font-jakarta), system-ui, -apple-system, 'Segoe UI', sans-serif",
  },
  components: {
    Form: { labelColor: "#6b7086", labelFontSize: 13, verticalLabelPadding: "0 0 6px" },
    Button: { fontWeight: 700, primaryShadow: "none" },
  },
};

const POINTS = [
  { color: "#3b82f6", strong: "Companies and users", rest: " across the whole platform, in one place." },
  { color: "#9333ea", strong: "Plans and subscriptions", rest: ": approve payments and change plans." },
  { color: "#0891b2", strong: "Platform settings", rest: ": brand, logo, emails and SMTP." },
];

/**
 * Two-column sign-in layout of the public site: dark brand panel on the left (hidden on small screens), the form card
 * on the right.
 */
export default function AuthShell({ children }: { children: React.ReactNode }) {
  const { brandName } = useBrand();
  return (
    <ConfigProvider theme={AUTH_THEME}>
      <div className="auth">
        <aside className="auth-side">
          <BrandLogo />
          <div className="pitch">
            <h2>Platform backoffice</h2>
            <p>For the Super Admin and Platform Staff of {brandName}.</p>
            <ul className="auth-points">
              {POINTS.map((p) => (
                <li key={p.strong}>
                  <i aria-hidden>
                    <b style={{ background: p.color }} />
                  </i>
                  <span>
                    <b style={{ color: "#fff" }}>{p.strong}</b>
                    {p.rest}
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <div className="mini">
            <span>
              <i style={{ background: "#6366f1" }} />
              Staff only
            </span>
            <span>
              <i style={{ background: "#10b981" }} />
              Separate from company logins
            </span>
          </div>
        </aside>

        <main className="auth-main">
          <div className="auth-top">
            <BrandLogo />
            <span className="tag">
              <i aria-hidden />
              Backoffice
            </span>
          </div>
          <div className="auth-center">
            <div className="panel">{children}</div>
          </div>
          <div className="auth-foot">
            <span>
              © {new Date().getFullYear()} {brandName}
            </span>
          </div>
        </main>
      </div>
    </ConfigProvider>
  );
}

/** Green check circle for the "done" states (password updated, account activated, link sent). */
export function DoneIcon() {
  return (
    <div className="done-ic" aria-hidden>
      <svg width="30" height="30" viewBox="0 0 20 20" fill="#047857">
        <path d="M8.2 13.4 4.8 10l1.1-1.1 2.3 2.3 5.9-5.9 1.1 1.1z" />
      </svg>
    </div>
  );
}
