"use client";

import { Alert } from "antd";
import { NO_COMPANY_MESSAGE } from "@/lib/api";

/** A page's load error; "pick a company first" is a hint, not an error. */
export default function PageError({ error, className = "mt-4" }: { error: string | null; className?: string }) {
  if (!error) return null;
  const noCompany = error === NO_COMPANY_MESSAGE;
  return <Alert type={noCompany ? "info" : "error"} title={error} className={className} showIcon />;
}
