import type { PublicSiteDto } from "@ebay-order-management/shared";

/**
 * What an email says. Everything here is plain text: the template escapes it, so callers never build HTML and user
 * input (names, notes, contact messages) is safe to pass as is.
 */
export interface EmailContent {
  /** Short grey line inbox lists show after the subject. */
  preview: string;
  heading: string;
  paragraphs: string[];
  /** Label / value rows in a tinted box. */
  details?: Array<[label: string, value: string]>;
  /** Large one-time code. */
  code?: string;
  /** Text somebody typed (line breaks kept). */
  quote?: string;
  /** Main button; a url starting with "/" is a portal page (MailerService adds PORTAL_URL). */
  action?: { label: string; url: string };
  /** Small print under the content: expiry, "ignore this email", … */
  notes?: string[];
}

export type EmailBrand = Pick<PublicSiteDto, "brandName" | "logoUrl" | "supportEmail">;

/** Same values as the public site (apps/frontend/styles/site.css, lib/brand.ts). */
const C = {
  bg: "#f7f7fb",
  white: "#ffffff",
  ink: "#151827",
  body: "#3f4458",
  muted: "#6b7086",
  line: "#e6e7ef",
  accountHolder: "#dc2626",
  stockOwner: "#9333ea",
  threePl: "#0891b2",
  admin: "#3b82f6",
};
/** Mail apps mostly ignore web fonts, so the site's font is used only where it's installed. */
const FONT = "'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** The uploaded logo, or the four role-colored squares (also when the logo is a local file mail apps can't load). */
function logoMark(brand: EmailBrand): string {
  if (brand.logoUrl && /^https?:\/\//.test(brand.logoUrl)) {
    return `<img src="${escapeHtml(brand.logoUrl)}" alt="" height="40" style="display:block;height:40px;width:auto;max-width:160px;border:0">`;
  }
  const square = (color: string) =>
    `<td width="12" height="12" bgcolor="${color}" style="width:12px;height:12px;border-radius:4px;font-size:0;line-height:0">&nbsp;</td>`;
  return (
    `<table role="presentation" cellpadding="0" cellspacing="2" border="0">` +
    `<tr>${square(C.accountHolder)}${square(C.stockOwner)}</tr><tr>${square(C.threePl)}${square(C.admin)}</tr></table>`
  );
}

/** Table layout with inline styles only: Outlook and Gmail drop most other CSS. */
export function renderEmailHtml(content: EmailContent, brand: EmailBrand): string {
  const e = escapeHtml;
  const name = e(brand.brandName);
  const parts: string[] = [
    `<h1 style="margin:0 0 14px;font:800 26px/1.2 ${FONT};letter-spacing:-.02em;color:${C.ink}">${e(content.heading)}</h1>`,
    ...content.paragraphs.map((p) => `<p style="margin:0 0 14px;font:400 16px/1.6 ${FONT};color:${C.body}">${e(p)}</p>`),
  ];

  if (content.details?.length) {
    const rows = content.details
      .map(
        ([label, value]) =>
          `<tr><td valign="top" style="padding:6px 16px 6px 0;font:400 14px/1.5 ${FONT};color:${C.muted};white-space:nowrap">${e(label)}</td>` +
          `<td valign="top" align="right" style="padding:6px 0;font:700 14px/1.5 ${FONT};color:${C.ink};word-break:break-word">${e(value)}</td></tr>`,
      )
      .join("");
    parts.push(
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 18px"><tr>` +
        `<td bgcolor="${C.bg}" style="padding:10px 18px;border:1px solid ${C.line};border-radius:14px">` +
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows}</table></td></tr></table>`,
    );
  }
  if (content.code) {
    parts.push(
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 18px"><tr>` +
        `<td align="center" bgcolor="${C.bg}" style="padding:18px;border:1px solid ${C.line};border-radius:14px;font:800 34px/1.2 ${FONT};letter-spacing:8px;color:${C.ink}">${e(content.code)}</td></tr></table>`,
    );
  }
  if (content.quote) {
    parts.push(
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 18px"><tr>` +
        `<td style="padding:4px 0 4px 16px;border-left:3px solid ${C.admin};font:400 15px/1.6 ${FONT};color:${C.body};word-break:break-word">${e(content.quote).replace(/\r?\n/g, "<br>")}</td></tr></table>`,
    );
  }
  if (content.action) {
    const url = e(content.action.url);
    parts.push(
      `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0"><tr>` +
        `<td bgcolor="${C.ink}" style="border-radius:14px"><a href="${url}" style="display:inline-block;padding:14px 26px;font:700 15px/20px ${FONT};color:${C.white};text-decoration:none;border-radius:14px">${e(content.action.label)}</a></td></tr></table>`,
      `<p style="margin:0 0 14px;font:400 13px/1.6 ${FONT};color:${C.muted}">Button not working? Copy this link into your browser:<br>` +
        `<a href="${url}" style="color:${C.admin};word-break:break-all">${url}</a></p>`,
    );
  }
  if (content.notes?.length) {
    parts.push(
      `<div style="margin-top:20px;padding-top:16px;border-top:1px solid ${C.line}">` +
        content.notes.map((n) => `<p style="margin:0 0 6px;font:400 13px/1.6 ${FONT};color:${C.muted}">${e(n)}</p>`).join("") +
        `</div>`,
    );
  }

  const stripe = [C.accountHolder, C.stockOwner, C.threePl, C.admin]
    .map((color) => `<td width="25%" height="4" bgcolor="${color}" style="height:4px;font-size:0;line-height:0">&nbsp;</td>`)
    .join("");
  const support = brand.supportEmail
    ? `Need help? Email <a href="mailto:${e(brand.supportEmail)}" style="color:${C.ink};font-weight:700">${e(brand.supportEmail)}</a><br>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${e(content.heading)}</title>
</head>
<body style="margin:0;padding:0;background:${C.bg}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${e(content.preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.bg}"><tr><td align="center" style="padding:32px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">
<tr><td style="padding:0 8px 20px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="middle">${logoMark(brand)}</td>
<td valign="middle" style="padding-left:8px;font:800 22px/1.2 ${FONT};letter-spacing:-.02em;color:${C.ink}">${name}</td>
</tr></table></td></tr>
<tr><td bgcolor="${C.white}" style="border:1px solid ${C.line};border-radius:20px;overflow:hidden">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${stripe}</tr></table>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:30px 28px 24px">
${parts.join("\n")}
</td></tr></table>
</td></tr>
<tr><td align="center" style="padding:20px 8px 0;font:400 13px/1.7 ${FONT};color:${C.muted}">${support}&copy; ${new Date().getFullYear()} ${name}</td></tr>
</table>
</td></tr></table>
</body>
</html>`;
}

/** Plain-text version: for text-only mail apps, better spam scores, and the log when no SMTP host is saved. */
export function renderEmailText(content: EmailContent, brand: EmailBrand): string {
  return [
    content.heading,
    ...content.paragraphs,
    content.details?.map(([label, value]) => `${label}: ${value}`).join("\n"),
    content.code,
    content.quote,
    content.action && `${content.action.label}: ${content.action.url}`,
    content.notes?.join("\n"),
    `-- \n${brand.brandName}${brand.supportEmail ? `\nNeed help? ${brand.supportEmail}` : ""}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}
