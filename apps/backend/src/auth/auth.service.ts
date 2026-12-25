import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectModel } from "@nestjs/sequelize";
import { JwtService } from "@nestjs/jwt";
import * as bcrypt from "bcrypt";
import { Role, TokenPurpose, UserStatus } from "@ebay-order-management/shared";
import { Company } from "../database/models/company.model";
import { User } from "../database/models/user.model";
import { UserRoleAssignment } from "../database/models/user-role.model";
import { StaffProfile } from "../database/models/staff-profile.model";
import { BackofficeUser } from "../database/models/backoffice-user.model";
import { BackofficeStaffProfile } from "../database/models/backoffice-staff-profile.model";
import { MailerService } from "../mailer/mailer.service";
import { TokensService } from "../tokens/tokens.service";
import { RegisterDto } from "./dto/register.dto";
import { LoginDto } from "./dto/login.dto";
import { ForgotPasswordDto, ResetPasswordDto } from "./dto/password-reset.dto";
import { AcceptInviteDto } from "./dto/accept-invite.dto";
import { JwtPayload } from "./jwt.strategy";
import { RATE_WINDOW, RateLimitService, emailKey } from "../common/rate-limit.service";
import { portalRoleLabel } from "../common/role-label.util";
import { effectiveRoles, isCoAdmin, isRealAdmin } from "../common/admin-access.util";

const INVALID_CREDENTIALS = "Invalid credentials";

/** Token lifetime when the user ticks "Keep me logged in" on the login page. */
const REMEMBER_ME_EXPIRES_IN = "7d";

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @InjectModel(Company) private readonly companyModel: typeof Company,
    @InjectModel(User) private readonly userModel: typeof User,
    @InjectModel(UserRoleAssignment) private readonly userRoleModel: typeof UserRoleAssignment,
    @InjectModel(BackofficeUser) private readonly backofficeUserModel: typeof BackofficeUser,
    @InjectModel(BackofficeStaffProfile) private readonly backofficeStaffProfileModel: typeof BackofficeStaffProfile,
    private readonly jwtService: JwtService,
    private readonly tokensService: TokensService,
    private readonly mailer: MailerService,
    private readonly config: ConfigService,
    private readonly rateLimit: RateLimitService,
  ) {}

  async register(dto: RegisterDto) {
    if (dto.password !== dto.confirmPassword) {
      throw new BadRequestException("Passwords do not match");
    }

    const existing = await this.userModel.findOne({ where: { email: dto.email } });
    if (existing) {
      throw new ConflictException("An account with this email already exists");
    }

    const company = await this.companyModel.create({ name: dto.companyName });
    const passwordHash = await bcrypt.hash(dto.password, 10);
    const user = await this.userModel.create({
      companyId: company.id,
      email: dto.email,
      passwordHash,
      status: UserStatus.ACTIVE,
      inviteAcceptedAt: new Date(),
    });
    await this.userRoleModel.create({ userId: user.id, role: Role.ADMIN });

    await this.sendVerificationEmail(dto.email, company.id);

    return { companyId: company.id, userId: user.id };
  }

  async resendVerification(email: string) {
    const company = await this.findCompanyByAdminEmail(email);
    if (company.emailVerifiedAt) {
      throw new BadRequestException("This company is already verified");
    }
    await this.sendVerificationEmail(email, company.id);
    return { message: "Verification email sent" };
  }

  async verifyEmail(token: string) {
    const record = await this.tokensService.consume(token, TokenPurpose.EMAIL_VERIFY);
    const company = record.companyId ? await this.companyModel.findByPk(record.companyId) : null;
    if (!company) {
      throw new BadRequestException("Company not found");
    }
    company.emailVerifiedAt = new Date();
    await company.save();
    return { message: "Email verified" };
  }

  async verifyEmailByCode(email: string, code: string) {
    const company = await this.findCompanyByAdminEmail(email);
    if (company.emailVerifiedAt) {
      throw new BadRequestException("This company is already verified");
    }

    await this.tokensService.consumeByCode(email, code, TokenPurpose.EMAIL_VERIFY);

    company.emailVerifiedAt = new Date();
    await company.save();
    return { message: "Email verified" };
  }

  /** A fixed lifetime from login (not extended by activity): 7 days with "Keep me logged in", else JWT_EXPIRES_IN. */
  private signToken(payload: JwtPayload, rememberMe: boolean) {
    return rememberMe ? this.jwtService.signAsync(payload, { expiresIn: REMEMBER_ME_EXPIRES_IN }) : this.jwtService.signAsync(payload);
  }

  /**
   * A fresh token for the caller after its own session version changed (e.g. it changed its password, which ends every
   * other login): same claims, new `sv`, and it expires when the old one would have, so "Keep me logged in" is kept.
   */
  async reissueToken(current: JwtPayload, sessionVersion: number): Promise<string> {
    // Per-request fields JwtStrategy adds (re-read from the database every time) don't belong in the token.
    const { iat: _iat, exp, coAdmin: _coAdmin, isPartner: _isPartner, staffPermissions: _staffPermissions, ...claims } = current;
    const secondsLeft = exp ? Math.max(60, exp - Math.floor(Date.now() / 1000)) : undefined;
    return this.jwtService.signAsync({ ...claims, sv: sessionVersion }, secondsLeft ? { expiresIn: secondsLeft } : {});
  }

  /**
   * Failed-login lockout per email (security audit 2026-11-13): after 10 wrong passwords in 15 minutes the email is
   * refused for the rest of that window, whatever IP the attempts come from. A successful login clears the count.
   */
  async login(dto: LoginDto) {
    const failKey = `login-fail:${dto.context === "backoffice" ? "backoffice" : "portal"}:${emailKey(dto.email)}`;
    // Counted before the password check, so parallel attempts can't all slip past the cap; undone when it turns out
    // not to be a wrong password, cleared on success.
    this.rateLimit.hit(failKey, 10, RATE_WINDOW.FIFTEEN_MINUTES);
    try {
      const result =
        dto.context === "backoffice"
          ? await this.loginBackoffice(dto.email, dto.password, !!dto.rememberMe)
          : await this.loginPortal(dto.email, dto.password, dto.role, !!dto.rememberMe);
      this.rateLimit.clear(failKey);
      return result;
    } catch (err) {
      if (!(err instanceof UnauthorizedException && err.message === INVALID_CREDENTIALS)) this.rateLimit.undo(failKey);
      throw err;
    }
  }

  private async loginPortal(email: string, password: string, role: Role | undefined, rememberMe: boolean) {
    // A person can hold several role-scoped accounts under the same email, each with its own
    // password: the selected user type narrows to that account, then password confirms it.
    const candidates = await this.userModel.scope("withPassword").findAll({
      where: { email },
      include: [UserRoleAssignment, StaffProfile],
    });

    const scoped = role ? candidates.filter((c) => c.roleAssignments.some((r) => r.role === role)) : candidates;

    let user: User | null = null;
    for (const candidate of scoped) {
      if (candidate.passwordHash && (await bcrypt.compare(password, candidate.passwordHash))) {
        user = candidate;
        break;
      }
    }

    if (!user) {
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }
    if (user.status !== UserStatus.ACTIVE) {
      throw new UnauthorizedException("This account is not active");
    }

    const company = user.companyId ? await this.companyModel.findByPk(user.companyId) : null;
    if (!company?.emailVerifiedAt) {
      throw new UnauthorizedException("Please verify your company's email before logging in");
    }

    // A partner with Admin access acts as the Admin (common/admin-access.util.ts).
    const roles = effectiveRoles(
      user.roleAssignments.map((r) => r.role),
      user.staffProfile,
    );

    const payload: JwtPayload = {
      sub: user.id,
      companyId: user.companyId,
      email: user.email,
      roles,
      realm: "portal",
      sv: user.sessionVersion,
      coAdmin: isCoAdmin(user.staffProfile),
    };

    return { accessToken: await this.signToken(payload, rememberMe), user: this.portalSessionUser(user, roles) };
  }

  /** The `user` a portal login (or "Log in as") hands the portal to store with its token. */
  private portalSessionUser(user: User, roles: Role[]) {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      companyId: user.companyId,
      roles,
      staffPermissions: user.staffProfile
        ? {
            canManageOrders: user.staffProfile.canManageOrders,
            canManageStock: user.staffProfile.canManageStock,
            canManageUsers: user.staffProfile.canManageUsers,
            canGenerateInvoices: user.staffProfile.canGenerateInvoices,
            canViewFinancials: user.staffProfile.canViewFinancials,
            isPartner: user.staffProfile.isPartner,
            partnerPercent: user.staffProfile.partnerPercent,
            canManageProfitStatements: user.staffProfile.canManageProfitStatements,
            hasAdminAccess: isCoAdmin(user.staffProfile),
          }
        : null,
    };
  }

  /**
   * "Log in as" (decided 2026-12-07): the real company Admin signs in as any ACTIVE account of its company, without its
   * password. The token carries the Admin (`imp`) and expires with the Admin's own login; the account itself isn't
   * touched (no session bump, its own logins carry on). Going back is client-side: the portal kept the Admin's token.
   */
  async impersonate(admin: JwtPayload, targetId: string) {
    if (admin.imp) throw new ForbiddenException("Go back to your own account first.");
    if (!isRealAdmin(admin)) throw new ForbiddenException("Only the company Admin can log in as another user.");
    if (targetId === admin.sub) throw new BadRequestException("This is already your account.");
    const target = await this.userModel.findByPk(targetId, { include: [UserRoleAssignment, StaffProfile] });
    if (!target || target.companyId !== admin.companyId) throw new NotFoundException("User not found");
    if (target.status !== UserStatus.ACTIVE) throw new BadRequestException("You can only log in as an active account.");

    const adminAccount = await this.userModel.findByPk(admin.sub, { attributes: ["id", "sessionVersion"] });
    if (!adminAccount) throw new UnauthorizedException();

    const roles = effectiveRoles(
      target.roleAssignments.map((r) => r.role),
      target.staffProfile,
    );
    const payload: JwtPayload = {
      sub: target.id,
      companyId: target.companyId,
      email: target.email,
      roles,
      realm: "portal",
      sv: target.sessionVersion,
      coAdmin: isCoAdmin(target.staffProfile),
      imp: { sub: admin.sub, sv: adminAccount.sessionVersion },
    };
    // Never outlives the Admin's own login.
    const secondsLeft = admin.exp ? admin.exp - Math.floor(Date.now() / 1000) : undefined;
    if (secondsLeft !== undefined && secondsLeft < 60) throw new UnauthorizedException("Your session is about to expire. Please log in again.");
    this.logger.log(`[log in as] Admin ${admin.sub} (${admin.email}) → user ${target.id} (${target.email}), company ${admin.companyId}`);
    return {
      accessToken: await this.jwtService.signAsync(payload, secondsLeft ? { expiresIn: secondsLeft } : {}),
      user: this.portalSessionUser(target, roles),
    };
  }

  private async loginBackoffice(email: string, password: string, rememberMe: boolean) {
    const user = await this.backofficeUserModel.scope("withPassword").findOne({
      where: { email },
      include: [BackofficeStaffProfile],
    });

    if (!user || !user.passwordHash || !(await bcrypt.compare(password, user.passwordHash))) {
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }
    if (user.status !== UserStatus.ACTIVE) {
      throw new UnauthorizedException("This account is not active");
    }

    const roles = [user.role];

    const payload: JwtPayload = {
      sub: user.id,
      companyId: null,
      email: user.email,
      roles,
      realm: "backoffice",
      sv: user.sessionVersion,
    };

    return {
      accessToken: await this.signToken(payload, rememberMe),
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        companyId: null,
        roles,
        staffPermissions: user.backofficeStaffProfile
          ? {
              canManageOrders: user.backofficeStaffProfile.canManageOrders,
              canManageStock: user.backofficeStaffProfile.canManageStock,
              canManageUsers: user.backofficeStaffProfile.canManageUsers,
              canGenerateInvoices: user.backofficeStaffProfile.canGenerateInvoices,
              canViewFinancials: user.backofficeStaffProfile.canViewFinancials,
            }
          : null,
      },
    };
  }

  /**
   * One email can hold a separate account (and password) per user type, and per company, so the reset is for the chosen
   * type only: one link per matching account, each email naming the account. The backoffice form only ever resets
   * backoffice accounts. Emails aren't awaited, so neither the reply nor how long it takes says whether the account exists.
   */
  async forgotPassword(dto: ForgotPasswordDto) {
    const reply = { message: "If that email exists, a reset link has been sent" };

    if (dto.context === "backoffice") {
      const backofficeUser = await this.backofficeUserModel.findOne({ where: { email: dto.email } });
      if (backofficeUser) {
        const record = await this.tokensService.issue({
          email: dto.email,
          companyId: null,
          backofficeUserId: backofficeUser.id,
          purpose: TokenPurpose.PASSWORD_RESET,
        });
        this.sendResetEmail(dto.email, "backoffice", null, `${this.config.get<string>("BACKOFFICE_URL")}/reset-password?token=${record.token}`);
      }
      return reply;
    }

    const accounts = await this.userModel.findAll({ where: { email: dto.email }, include: [UserRoleAssignment, Company] });
    for (const account of accounts) {
      const roles = account.roleAssignments.map((r) => r.role);
      if (dto.role && !roles.includes(dto.role)) continue;
      const record = await this.tokensService.issue({
        email: dto.email,
        companyId: account.companyId,
        userId: account.id,
        purpose: TokenPurpose.PASSWORD_RESET,
      });
      const url = `${this.config.get<string>("PORTAL_URL")}/reset-password?token=${record.token}`;
      this.sendResetEmail(dto.email, portalRoleLabel(roles), account.company?.name ?? null, url);
    }
    return reply;
  }

  private sendResetEmail(email: string, accountType: string, companyName: string | null, url: string) {
    void this.mailer.send(email, `Reset your ${accountType} password`, {
      preview: "Choose a new password. The link works for 30 minutes.",
      heading: `Reset your ${accountType} password`,
      paragraphs: ["We received a request to reset the password of this account. Choose a new one with the button below."],
      details: [
        ["Email", email],
        ["Account", accountType === "backoffice" ? "Backoffice" : accountType],
        ...(companyName ? ([["Company", companyName]] as Array<[string, string]>) : []),
      ],
      action: { label: "Choose a new password", url },
      notes: [
        "This link expires in 30 minutes and can be used once.",
        "Only this account's password changes. If you didn't ask for this, you can ignore this email.",
      ],
    });
  }

  async resetPassword(dto: ResetPasswordDto) {
    if (dto.password !== dto.confirmPassword) {
      throw new BadRequestException("Passwords do not match");
    }

    const record = await this.tokensService.consume(dto.token, TokenPurpose.PASSWORD_RESET);
    const passwordHash = await bcrypt.hash(dto.password, 10);

    if (record.backofficeUserId) {
      const user = await this.backofficeUserModel.findByPk(record.backofficeUserId);
      if (!user) throw new BadRequestException("User not found");
      user.passwordHash = passwordHash;
      // Ends every existing login of this account.
      user.sessionVersion += 1;
      await user.save();
      return { message: "Password updated" };
    }

    const user = record.userId ? await this.userModel.findByPk(record.userId) : null;
    if (!user) {
      throw new BadRequestException("User not found");
    }
    user.passwordHash = passwordHash;
    // Ends every existing login of this account.
    user.sessionVersion += 1;
    await user.save();

    return { message: "Password updated" };
  }

  async acceptInvite(dto: AcceptInviteDto) {
    if (dto.password !== dto.confirmPassword) {
      throw new BadRequestException("Passwords do not match");
    }

    const record = await this.tokensService.consume(dto.token, TokenPurpose.USER_INVITE);
    const passwordHash = await bcrypt.hash(dto.password, 10);

    if (record.backofficeUserId) {
      const user = await this.backofficeUserModel.findByPk(record.backofficeUserId);
      if (!user) throw new BadRequestException("User not found");
      user.passwordHash = passwordHash;
      user.status = UserStatus.ACTIVE;
      user.sessionVersion += 1;
      await user.save();
      return { message: "Account activated, you can now log in" };
    }

    const user = record.userId ? await this.userModel.findByPk(record.userId) : null;
    if (!user) {
      throw new BadRequestException("User not found");
    }
    // A disabled account (e.g. its company's subscription lapsed) can't be revived through an old invite link.
    if (user.status === UserStatus.DISABLED) {
      throw new BadRequestException("This account has been deactivated. Please contact your company admin.");
    }

    user.passwordHash = passwordHash;
    user.status = UserStatus.ACTIVE;
    user.inviteAcceptedAt = new Date();
    user.sessionVersion += 1;
    await user.save();

    return { message: "Account activated, you can now log in" };
  }

  private async findCompanyByAdminEmail(email: string): Promise<Company> {
    const user = await this.userModel.findOne({ where: { email } });
    if (!user || !user.companyId) {
      throw new BadRequestException("No company found for this email");
    }
    const company = await this.companyModel.findByPk(user.companyId);
    if (!company) {
      throw new BadRequestException("Company not found");
    }
    return company;
  }

  private async sendVerificationEmail(email: string, companyId: string) {
    const record = await this.tokensService.issue({
      email,
      companyId,
      purpose: TokenPurpose.EMAIL_VERIFY,
      withCode: true,
    });

    const url = `${this.config.get<string>("PORTAL_URL")}/verify-email?token=${record.token}`;
    await this.mailer.send(email, "Verify your company email", {
      preview: `Your verification code is ${record.code}`,
      heading: "Verify your email",
      paragraphs: ["Enter this code on the verification screen to finish setting up your company, or use the button."],
      code: record.code ?? undefined,
      action: { label: "Verify my email", url },
      notes: ["The code and link expire in 30 minutes.", "If you didn't register a company, you can ignore this email."],
    });
  }
}
