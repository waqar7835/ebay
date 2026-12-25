import { randomBytes, randomInt } from "crypto";
import { BadRequestException, Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/sequelize";
import { TokenPurpose } from "@ebay-order-management/shared";
import { VerificationToken } from "../database/models/verification-token.model";

const TTL_MINUTES: Record<TokenPurpose, number> = {
  [TokenPurpose.EMAIL_VERIFY]: 30,
  [TokenPurpose.PASSWORD_RESET]: 30,
  [TokenPurpose.USER_INVITE]: 60 * 24 * 7,
};

/** Wrong codes allowed per emailed code; after that the code is dead and a new one must be requested. */
const MAX_CODE_ATTEMPTS = 5;
const REQUEST_NEW_CODE = "Please request a new code.";

@Injectable()
export class TokensService {
  /** Tries per code (token id), in memory like RateLimitService; the dead code itself is cleared in the database. */
  private readonly codeAttempts = new Map<string, { count: number; expiresAt: number }>();

  constructor(@InjectModel(VerificationToken) private readonly tokenModel: typeof VerificationToken) {}

  async issue(params: {
    email: string;
    companyId: string | null;
    userId?: string;
    backofficeUserId?: string;
    purpose: TokenPurpose;
    withCode?: boolean;
  }): Promise<VerificationToken> {
    const token = randomBytes(32).toString("hex");
    const expiresAt = new Date(Date.now() + TTL_MINUTES[params.purpose] * 60_000);
    const code = params.withCode ? String(randomInt(100_000, 1_000_000)) : null;

    return this.tokenModel.create({
      token,
      code,
      email: params.email,
      companyId: params.companyId,
      userId: params.userId ?? null,
      backofficeUserId: params.backofficeUserId ?? null,
      purpose: params.purpose,
      expiresAt,
    });
  }

  async consume(token: string, purpose: TokenPurpose): Promise<VerificationToken> {
    const record = await this.tokenModel.findOne({ where: { token, purpose } });

    if (!record) {
      throw new BadRequestException("Invalid or unknown token");
    }
    if (record.usedAt) {
      throw new BadRequestException("This link has already been used");
    }
    if (record.expiresAt.getTime() < Date.now()) {
      throw new BadRequestException("This link has expired");
    }

    record.usedAt = new Date();
    await record.save();

    return record;
  }

  /**
   * Consumes the latest unused code issued for this email/purpose. After MAX_CODE_ATTEMPTS wrong tries the code stops
   * working; the link in the same email still does, so guessing can't lock the owner out.
   */
  async consumeByCode(email: string, code: string, purpose: TokenPurpose): Promise<VerificationToken> {
    const record = await this.tokenModel.findOne({
      where: { email, purpose, usedAt: null },
      order: [["createdAt", "DESC"]],
    });

    if (!record || !record.code) {
      throw new BadRequestException(`This code is no longer valid. ${REQUEST_NEW_CODE}`);
    }
    if (record.expiresAt.getTime() < Date.now()) {
      throw new BadRequestException(`This code has expired. ${REQUEST_NEW_CODE}`);
    }

    // Counted before comparing, so parallel guesses can't slip past the cap.
    const attempt = this.countAttempt(record);
    if (attempt > MAX_CODE_ATTEMPTS) {
      throw new BadRequestException(`Too many wrong codes. ${REQUEST_NEW_CODE}`);
    }
    if (record.code !== code) {
      const left = MAX_CODE_ATTEMPTS - attempt;
      if (left === 0) {
        record.code = null;
        await record.save();
        throw new BadRequestException(`Too many wrong codes. ${REQUEST_NEW_CODE}`);
      }
      throw new BadRequestException(`That code is incorrect. ${left} ${left === 1 ? "try" : "tries"} left.`);
    }

    record.usedAt = new Date();
    await record.save();
    this.codeAttempts.delete(record.id);

    return record;
  }

  private countAttempt(record: VerificationToken): number {
    const now = Date.now();
    for (const [id, entry] of this.codeAttempts) {
      if (entry.expiresAt < now) this.codeAttempts.delete(id);
    }
    const count = (this.codeAttempts.get(record.id)?.count ?? 0) + 1;
    this.codeAttempts.set(record.id, { count, expiresAt: record.expiresAt.getTime() });
    return count;
  }
}
