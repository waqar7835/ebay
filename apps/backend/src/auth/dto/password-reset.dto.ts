import { IsEmail, IsIn, IsOptional, IsString, MinLength } from "class-validator";
import { PORTAL_ROLES, Role } from "@ebay-order-management/shared";
import type { LoginContext } from "./login.dto";

export class ForgotPasswordDto {
  @IsEmail()
  email!: string;

  // Which login the reset is for; the backoffice app sends "backoffice", anything else is the portal.
  @IsOptional()
  @IsIn(["backoffice", "portal"])
  context?: LoginContext;

  // Portal only: the user type whose password to reset. Left out = a link for each account with this email.
  @IsOptional()
  @IsIn(PORTAL_ROLES)
  role?: Role;
}

export class ResetPasswordDto {
  @IsString()
  token!: string;

  @MinLength(8)
  password!: string;

  @MinLength(8)
  confirmPassword!: string;
}
