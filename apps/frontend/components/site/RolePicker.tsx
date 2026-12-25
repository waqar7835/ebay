"use client";

import { Role } from "@ebay-order-management/shared";
import { Radio, type RadioGroupProps } from "antd";
import { ROLE_COLORS } from "@/lib/brand";

export const USER_TYPES: { role: Role; label: string; color: string; bg: string }[] = [
  { role: Role.ADMIN, label: "Admin", color: ROLE_COLORS.admin, bg: "#eaf2ff" },
  { role: Role.STAFF, label: "Staff", color: ROLE_COLORS.staff, bg: "#e9efff" },
  { role: Role.ACCOUNT_HOLDER, label: "Account Holder", color: ROLE_COLORS.accountHolder, bg: "#fff1ee" },
  { role: Role.STOCK_OWNER, label: "Stock Owner", color: ROLE_COLORS.stockOwner, bg: "#f7eeff" },
  { role: Role.THREE_PL, label: "3PL", color: ROLE_COLORS.threePl, bg: "#e8f9fc" },
  { role: Role.EXTERNAL_BUYER, label: "External", color: ROLE_COLORS.external, bg: "#fefbe8" },
];

/** The role-colored user type picker of the login and forgot password forms (value / onChange come from Form.Item). */
export default function RolePicker(props: Pick<RadioGroupProps, "id" | "value" | "onChange">) {
  return (
    <Radio.Group {...props} className="role-pick">
      {USER_TYPES.map((t) => (
        <Radio.Button key={t.role} value={t.role} style={{ "--rc": t.color, "--rbg": t.bg } as React.CSSProperties}>
          <i style={{ background: t.color }} />
          {t.label}
        </Radio.Button>
      ))}
    </Radio.Group>
  );
}
