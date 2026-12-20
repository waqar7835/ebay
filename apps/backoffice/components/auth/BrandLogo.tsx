"use client";

import Link from "next/link";
import { mediaUrl } from "@/lib/api";
import { useBrand } from "./SiteSettingsProvider";

/** Four role colors, as on the public site, when no platform logo is uploaded. */
const SQUARES = ["#dc2626", "#9333ea", "#0891b2", "#3b82f6"];

/** The platform logo (or the four role-colored squares) + the brand name, linking to the login page. */
export default function BrandLogo() {
  const { brandName, logoUrl } = useBrand();
  return (
    <Link className="logo" href="/" aria-label={`${brandName} backoffice`}>
      {logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="logo-img" src={mediaUrl(logoUrl)} alt="" />
      ) : (
        <b aria-hidden>
          {SQUARES.map((c) => (
            <i key={c} style={{ background: c }} />
          ))}
        </b>
      )}
      {brandName}
    </Link>
  );
}
