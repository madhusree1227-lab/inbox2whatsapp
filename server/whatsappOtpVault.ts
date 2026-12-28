import crypto from 'node:crypto';
import { maskPhoneNumber, validateEmployeeWhatsAppPhone } from '../src/utils/whatsappMapping';
import type { MetaDeliveryMode } from './metaWhatsAppClient';

export interface OtpChallengeRecord {
  challengeId: string;
  companyId: string;
  userId: string;
  normalizedPhone: string;
  maskedPhone: string;
  salt: string;
  codeHashHex: string;
  createdAtMs: number;
  expiresAtMs: number;
  attemptsUsed: number;
  maxAttempts: number;
  deliveryMode: MetaDeliveryMode;
  providerMessageId: string;
  consumed: boolean;
}

export interface CreateOtpChallengeResult {
  ok: boolean;
  challengeId?: string;
  otpCode?: string;
  normalizedPhone?: string;
  maskedPhone?: string;
  expiresAt?: string;
  ttlMinutes?: number;
  error?: string;
  retryAfterSeconds?: number;
  code?: 'INVALID_PHONE' | 'RATE_LIMITED';
}

export interface VerifyOtpChallengeResult {
  ok: boolean;
  status: 'verified' | 'invalid_code' | 'expired' | 'max_attempts' | 'not_found' | 'phone_mismatch';
  remainingAttempts?: number;
  normalizedPhone?: string;
  maskedPhone?: string;
  deliveryMode?: MetaDeliveryMode;
  verifiedAt?: string;
  error?: string;
}

export interface WhatsAppOtpVaultOptions {
  secret?: string;
  ttlMs?: number;
  maxAttempts?: number;
  rateLimitWindowMs?: number;
  rateLimitMaxRequests?: number;
  clockFn?: () => number;
  randomCodeFn?: () => string;
}

/**
 * Single-instance, in-memory OTP challenge vault.
 * - Generates cryptographically random 6-digit codes via crypto.randomInt
 * - Stores ONLY salted HMAC-SHA256 digests (never plaintext OTPs)
 * - Enforces expiry (default 10 min), attempt cap (default 5), and per-UID rate limits (3 / 15 min)
 * - Uses constant-time comparison (crypto.timingSafeEqual)
 * - Resets automatically on server restart (Option B single-instance dev mode)
 */
export class WhatsAppOtpVault {
  private readonly secret: Buffer;
  private readonly ttlMs: number;
  private readonly maxAttempts: number;
  private readonly rateLimitWindowMs: number;
  private readonly rateLimitMaxRequests: number;
  private readonly clockFn: () => number;
  private readonly randomCodeFn: () => string;

  private readonly challenges = new Map<string, OtpChallengeRecord>();
  private readonly requestTimestamps = new Map<string, number[]>();

  constructor(options: WhatsAppOtpVaultOptions = {}) {
    const rawSecret =
      options.secret ||
      process.env.COMPANY_OTP_SECRET ||
      process.env.COMPANY_TOKEN_ENCRYPTION_KEY ||
      '';
    this.secret = rawSecret ? Buffer.from(rawSecret, 'utf8') : crypto.randomBytes(32);
    this.ttlMs = Math.max(30_000, options.ttlMs ?? 10 * 60 * 1000);
    this.maxAttempts = Math.max(1, Math.min(10, options.maxAttempts ?? 5));
    this.rateLimitWindowMs = Math.max(10_000, options.rateLimitWindowMs ?? 15 * 60 * 1000);
    this.rateLimitMaxRequests = Math.max(1, Math.min(20, options.rateLimitMaxRequests ?? 3));
    this.clockFn = options.clockFn ?? (() => Date.now());
    this.randomCodeFn =
      options.randomCodeFn ?? (() => String(crypto.randomInt(100000, 1000000)));
  }

  private userKey(companyId: string, userId: string): string {
    return `${companyId}:${userId}`;
  }

  private hashCode(salt: string, otpCode: string, companyId: string, userId: string, normalizedPhone: string): string {
    return crypto
      .createHmac('sha256', this.secret)
      .update(`${salt}|${companyId}|${userId}|${normalizedPhone}|${otpCode}`, 'utf8')
      .digest('hex');
  }

  private pruneExpired(nowMs: number): void {
    for (const [key, rec] of this.challenges.entries()) {
      if (nowMs >= rec.expiresAtMs + 60_000 || rec.consumed) {
        this.challenges.delete(key);
      }
    }
    for (const [key, stamps] of this.requestTimestamps.entries()) {
      const fresh = stamps.filter((ts) => nowMs - ts < this.rateLimitWindowMs);
      if (fresh.length === 0) {
        this.requestTimestamps.delete(key);
      } else {
        this.requestTimestamps.set(key, fresh);
      }
    }
  }

  /**
   * Issues a new OTP challenge for the authenticated employee.
   * Returns `otpCode` strictly to the calling backend route so it can hand it off to
   * Meta Cloud API; callers must NEVER return `otpCode` in HTTP responses or logs.
   */
  issueChallenge(input: { companyId: string; userId: string; rawPhone: string }): CreateOtpChallengeResult {
    const nowMs = this.clockFn();
    this.pruneExpired(nowMs);

    const phoneCheck = validateEmployeeWhatsAppPhone(input.rawPhone);
    if (!phoneCheck.valid) {
      return {
        ok: false,
        code: 'INVALID_PHONE',
        error: phoneCheck.error || 'Enter a valid WhatsApp number with country code.',
      };
    }

    const key = this.userKey(input.companyId, input.userId);
    const recent = (this.requestTimestamps.get(key) || []).filter((ts) => nowMs - ts < this.rateLimitWindowMs);
    if (recent.length >= this.rateLimitMaxRequests) {
      const oldest = recent[0];
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.rateLimitWindowMs - nowMs) / 1000));
      return {
        ok: false,
        code: 'RATE_LIMITED',
        retryAfterSeconds,
        error: `Too many verification code requests. Please wait ${Math.ceil(retryAfterSeconds / 60)} minute(s) and try again.`,
      };
    }

    const otpCode = this.randomCodeFn();
    if (!/^\d{6}$/.test(otpCode)) {
      throw new Error('OTP generator produced an invalid code format.');
    }

    const salt = crypto.randomBytes(16).toString('hex');
    const challengeId = `otp_${crypto.randomBytes(12).toString('hex')}`;
    const expiresAtMs = nowMs + this.ttlMs;

    const record: OtpChallengeRecord = {
      challengeId,
      companyId: input.companyId,
      userId: input.userId,
      normalizedPhone: phoneCheck.normalized,
      maskedPhone: maskPhoneNumber(phoneCheck.normalized),
      salt,
      codeHashHex: this.hashCode(salt, otpCode, input.companyId, input.userId, phoneCheck.normalized),
      createdAtMs: nowMs,
      expiresAtMs,
      attemptsUsed: 0,
      maxAttempts: this.maxAttempts,
      deliveryMode: 'test_mock',
      providerMessageId: '',
      consumed: false,
    };

    // Replace any previous active challenge for this employee
    this.challenges.set(key, record);
    recent.push(nowMs);
    this.requestTimestamps.set(key, recent);

    return {
      ok: true,
      challengeId,
      otpCode,
      normalizedPhone: phoneCheck.normalized,
      maskedPhone: record.maskedPhone,
      expiresAt: new Date(expiresAtMs).toISOString(),
      ttlMinutes: Math.max(1, Math.round(this.ttlMs / 60_000)),
    };
  }

  /**
   * Records the actual Meta Cloud API delivery mode and message ID after dispatch.
   */
  recordDispatchOutcome(
    companyId: string,
    userId: string,
    challengeId: string,
    outcome: { deliveryMode: MetaDeliveryMode; providerMessageId: string; sent: boolean }
  ): void {
    const key = this.userKey(companyId, userId);
    const rec = this.challenges.get(key);
    if (!rec || rec.challengeId !== challengeId) return;
    if (!outcome.sent) {
      // Remove undelivered challenge so stale codes cannot be accepted
      this.challenges.delete(key);
      return;
    }
    rec.deliveryMode = outcome.deliveryMode;
    rec.providerMessageId = outcome.providerMessageId;
  }

  /**
   * Verifies a user-submitted 6-digit code in constant time.
   * Never accepts codes after expiry, max attempts, consumption, or phone mismatch.
   */
  verifyChallenge(input: {
    companyId: string;
    userId: string;
    code: string;
    rawPhone?: string;
    challengeId?: string;
  }): VerifyOtpChallengeResult {
    const nowMs = this.clockFn();
    const key = this.userKey(input.companyId, input.userId);
    const rec = this.challenges.get(key);

    if (!rec || rec.consumed) {
      return {
        ok: false,
        status: 'not_found',
        error: 'No active verification code found. Request a new code.',
      };
    }

    if (input.challengeId && input.challengeId !== rec.challengeId) {
      return {
        ok: false,
        status: 'not_found',
        error: 'Verification challenge does not match the latest code. Request a new code.',
      };
    }

    if (nowMs >= rec.expiresAtMs) {
      this.challenges.delete(key);
      return {
        ok: false,
        status: 'expired',
        error: 'This verification code has expired. Request a new code.',
      };
    }

    if (input.rawPhone) {
      const check = validateEmployeeWhatsAppPhone(input.rawPhone);
      if (!check.valid || check.normalized !== rec.normalizedPhone) {
        return {
          ok: false,
          status: 'phone_mismatch',
          error: 'The phone number changed after requesting the code. Request a new code.',
        };
      }
    }

    const cleanedCode = String(input.code || '').trim();
    if (!/^\d{6}$/.test(cleanedCode)) {
      rec.attemptsUsed += 1;
      if (rec.attemptsUsed >= rec.maxAttempts) {
        this.challenges.delete(key);
        return {
          ok: false,
          status: 'max_attempts',
          remainingAttempts: 0,
          error: 'Maximum verification attempts exceeded. Request a new code.',
        };
      }
      return {
        ok: false,
        status: 'invalid_code',
        remainingAttempts: rec.maxAttempts - rec.attemptsUsed,
        error: 'Enter the 6-digit verification code.',
      };
    }

    const candidateHex = this.hashCode(rec.salt, cleanedCode, rec.companyId, rec.userId, rec.normalizedPhone);
    const candidateBuf = Buffer.from(candidateHex, 'hex');
    const storedBuf = Buffer.from(rec.codeHashHex, 'hex');
    const isMatch = candidateBuf.length === storedBuf.length && crypto.timingSafeEqual(candidateBuf, storedBuf);

    if (!isMatch) {
      rec.attemptsUsed += 1;
      if (rec.attemptsUsed >= rec.maxAttempts) {
        this.challenges.delete(key);
        return {
          ok: false,
          status: 'max_attempts',
          remainingAttempts: 0,
          error: 'Maximum verification attempts exceeded. Request a new code.',
        };
      }
      return {
        ok: false,
        status: 'invalid_code',
        remainingAttempts: rec.maxAttempts - rec.attemptsUsed,
        error: `Incorrect code. ${rec.maxAttempts - rec.attemptsUsed} attempt(s) remaining.`,
      };
    }

    rec.consumed = true;
    this.challenges.delete(key);

    return {
      ok: true,
      status: 'verified',
      normalizedPhone: rec.normalizedPhone,
      maskedPhone: rec.maskedPhone,
      deliveryMode: rec.deliveryMode,
      verifiedAt: new Date(nowMs).toISOString(),
    };
  }

  hasActiveChallenge(companyId: string, userId: string): boolean {
    const rec = this.challenges.get(this.userKey(companyId, userId));
    if (!rec || rec.consumed) return false;
    return this.clockFn() < rec.expiresAtMs;
  }

  clearChallenge(companyId: string, userId: string): void {
    this.challenges.delete(this.userKey(companyId, userId));
  }
}

export const defaultWhatsAppOtpVault = new WhatsAppOtpVault();
