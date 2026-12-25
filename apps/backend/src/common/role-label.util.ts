import { Role } from "@ebay-order-management/shared";

/** User type names as the portal login page shows them. */
const PORTAL_ROLE_LABEL: Partial<Record<Role, string>> = {
  [Role.ADMIN]: "Admin",
  [Role.STAFF]: "Staff",
  [Role.ACCOUNT_HOLDER]: "Account Holder",
  [Role.STOCK_OWNER]: "Stock Owner",
  [Role.THREE_PL]: "3PL",
  [Role.EXTERNAL_BUYER]: "External",
};

/** "Staff", or "Account Holder / Stock Owner" for an account holding several roles. */
export function portalRoleLabel(roles: Role[]): string {
  return roles.map((r) => PORTAL_ROLE_LABEL[r] ?? r).join(" / ");
}
