import type { Role } from "@ebay-order-management/shared";
import type { StoredUser } from "./api";

/**
 * Mirrors the backend's UsersService.assertCanChange (decided 2026-11-13), so the Users pages only offer what will work.
 * A partner with Admin access logs in with ADMIN in its roles; the real company Admin has no STAFF role.
 */
export function isRealAdmin(me: StoredUser | null): boolean {
  return !!me && me.roles.includes("ADMIN" as Role) && !me.roles.includes("STAFF" as Role);
}

/** The Admin or a partner with Admin access: Staff permissions, subscription, and everything else the Admin does. */
export function actsAsAdmin(me: StoredUser | null): boolean {
  return !!me && me.roles.includes("ADMIN" as Role);
}

/**
 * Owner pricing (decided 2026-11-19): an Account Holder's owned products, "Resync prices" and manual order prices are for
 * the real company Admin and partners only (mirrors the backend's canSetOrderPrices).
 */
export function canSetOrderPrices(me: StoredUser | null): boolean {
  return isRealAdmin(me) || !!me?.staffPermissions?.isPartner;
}

interface Target {
  id: string;
  roles: Role[];
  staffProfile?: { isPartner: boolean } | null;
}

/**
 * Why `me` can't change this account on the Users pages, or null when it can. The Admin's account: only the Admin
 * itself (edit only). A partner's account: only the real Admin. Your own account: use the Profile page.
 */
export function changeBlockedReason(me: StoredUser | null, target: Target): string | null {
  if (!me) return "Loading…";
  if (target.roles.includes("ADMIN" as Role)) {
    return isRealAdmin(me) && me.id === target.id ? null : "Only the company Admin can change the Admin's account.";
  }
  if (me.id === target.id) return "You can't change your own account here — use your Profile page.";
  if (target.staffProfile?.isPartner && !isRealAdmin(me)) return "Only the company Admin can change a partner's account.";
  return null;
}

/**
 * An External user (decided 2026-12-09) that isn't also a manager or another partner role: it gets the Shop, its own
 * orders and its credit instead of the usual screens (mirrors the backend's isExternalBuyerOnly).
 */
export function isExternalOnly(me: StoredUser | null): boolean {
  const roles = me?.roles ?? [];
  return (
    roles.includes("EXTERNAL_BUYER" as Role) &&
    !roles.some((r) => ["ADMIN", "STAFF", "ACCOUNT_HOLDER", "STOCK_OWNER", "THREE_PL"].includes(r))
  );
}
