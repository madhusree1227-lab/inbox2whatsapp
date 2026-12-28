import crypto from 'node:crypto';
import { maskPhoneNumber } from '../src/utils/whatsappMapping';
import { normalizeRecipientPhone } from '../src/utils/phone';
import type { MetaDeliveryMode, MetaWebhookDeliveryStatus } from './metaWhatsAppClient';

export const PERSISTENCE_MODE = 'temporary_memory' as const;
export const SINGLE_INSTANCE_NOTICE =
  'Temporary single-instance in-memory state only (Option B). Resets on server restart and is not permanently persisted to Firestore until Firebase Admin SDK writes are enabled.';

export type TempEventAction =
  | 'otp_requested'
  | 'otp_verified_temp'
  | 'otp_failed'
  | 'otp_mock_issued'
  | 'number_changed_reset'
  | 'duplicate_blocked'
  | 'duplicate_approved_temp'
  | 'alert_sent'
  | 'alert_failed'
  | 'alert_skipped'
  | 'webhook_status'
  | 'test_send';

export interface TempVerifiedBinding {
  companyId: string;
  userId: string;
  normalizedPhone: string;
  maskedPhone: string;
  verifiedAt: string;
  deliveryMode: MetaDeliveryMode;
  isMockVerification: boolean;
}

export interface TempDispatchRecord {
  dedupeKey: string;
  companyId: string;
  alertId: string;
  departmentId: string;
  userId: string;
  maskedPhone: string;
  providerMessageId: string;
  status: 'sent' | 'delivered' | 'read' | 'failed' | 'skipped' | 'unconfigured' | 'blocked_allowlist';
  deliveryMode: MetaDeliveryMode;
  attempts: number;
  errorCode: string;
  errorDetails: string;
  updatedAt: string;
}

export interface TempAuditEvent {
  eventId: string;
  companyId: string;
  action: TempEventAction;
  actorUid: string;
  targetUid: string;
  departmentId: string;
  maskedPhone: string;
  deliveryMode: string;
  details: string;
  createdAt: string;
}

export interface TempDevStateSnapshot {
  persistenceMode: typeof PERSISTENCE_MODE;
  persistent: false;
  singleInstanceOnly: true;
  resetsOnRestart: true;
  notice: string;
  serverStartedAt: string;
  selfVerification: TempVerifiedBinding | null;
  verifiedMembers?: Array<Omit<TempVerifiedBinding, 'normalizedPhone'>>;
  dispatchRecords?: TempDispatchRecord[];
  webhookStatuses?: Array<{
    providerMessageId: string;
    status: MetaWebhookDeliveryStatus | TempDispatchRecord['status'];
    alertId: string;
    departmentId: string;
    userId: string;
    maskedPhone: string;
    errorCode: string;
    errorDetails: string;
    updatedAt: string;
  }>;
  events?: TempAuditEvent[];
}

/**
 * Single-instance, explicitly NON-PERSISTENT in-memory state store for Option B
 * development testing before Firebase Admin SDK Firestore writes are enabled.
 *
 * Security invariants:
 * - Never stores plaintext OTP codes, Meta access tokens, or app secrets.
 * - Masks phone numbers in all audit events and snapshot lists.
 * - Webhook statuses never modify email acknowledgement state.
 * - All data clears automatically on server restart.
 */
export class TempDevStateStore {
  private readonly serverStartedAt: string;
  private readonly maxEvents: number;
  private readonly maxDispatches: number;

  private readonly verifiedBindings = new Map<string, TempVerifiedBinding>();
  private readonly dispatches = new Map<string, TempDispatchRecord>();
  private readonly wamidIndex = new Map<string, string>(); // wamid -> dedupeKey
  private readonly events: TempAuditEvent[] = [];

  constructor(options: { maxEvents?: number; maxDispatches?: number; serverStartedAt?: string } = {}) {
    this.maxEvents = Math.max(20, Math.min(1000, options.maxEvents ?? 250));
    this.maxDispatches = Math.max(50, Math.min(2000, options.maxDispatches ?? 500));
    this.serverStartedAt = options.serverStartedAt || new Date().toISOString();
  }

  private memberKey(companyId: string, userId: string): string {
    return `${companyId}:${userId}`;
  }

  private dispatchKey(companyId: string, alertId: string, userId: string): string {
    return `${companyId}:${alertId}:${userId}:whatsapp`;
  }

  private sanitizeDetail(raw: string): string {
    return String(raw || '')
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
      .replace(/\b\d{6}\b/g, '[CODE]')
      .slice(0, 240);
  }

  logEvent(input: {
    companyId: string;
    action: TempEventAction;
    actorUid: string;
    targetUid?: string;
    departmentId?: string;
    phone?: string;
    deliveryMode?: string;
    details: string;
  }): TempAuditEvent {
    const event: TempAuditEvent = {
      eventId: `ev_${crypto.randomBytes(8).toString('hex')}`,
      companyId: input.companyId,
      action: input.action,
      actorUid: input.actorUid,
      targetUid: input.targetUid || input.actorUid,
      departmentId: input.departmentId || '',
      maskedPhone: input.phone
        ? input.phone.includes('•')
          ? input.phone.slice(0, 24)
          : maskPhoneNumber(input.phone)
        : '',
      deliveryMode: input.deliveryMode || '',
      details: this.sanitizeDetail(input.details),
      createdAt: new Date().toISOString(),
    };

    this.events.unshift(event);
    if (this.events.length > this.maxEvents) {
      this.events.length = this.maxEvents;
    }
    return event;
  }

  /**
   * Marks an employee number as TEMPORARILY verified in backend memory only.
   * Must be called ONLY after backend OTP verification succeeds.
   */
  setTemporaryVerification(input: {
    companyId: string;
    userId: string;
    normalizedPhone: string;
    deliveryMode: MetaDeliveryMode;
    verifiedAt?: string;
  }): TempVerifiedBinding {
    const normalized = normalizeRecipientPhone(input.normalizedPhone);
    const binding: TempVerifiedBinding = {
      companyId: input.companyId,
      userId: input.userId,
      normalizedPhone: normalized,
      maskedPhone: maskPhoneNumber(normalized),
      verifiedAt: input.verifiedAt || new Date().toISOString(),
      deliveryMode: input.deliveryMode,
      isMockVerification: input.deliveryMode === 'test_mock',
    };
    this.verifiedBindings.set(this.memberKey(input.companyId, input.userId), binding);
    return binding;
  }

  getTemporaryVerification(companyId: string, userId: string): TempVerifiedBinding | null {
    return this.verifiedBindings.get(this.memberKey(companyId, userId)) || null;
  }

  /**
   * Returns true only when this employee's currently registered phone matches
   * their temporarily backend-verified binding (and optionally excludes mock-only verification).
   */
  isPhoneTemporarilyVerified(
    companyId: string,
    userId: string,
    currentPhone: string,
    options: { allowMockVerification?: boolean } = {}
  ): boolean {
    const binding = this.getTemporaryVerification(companyId, userId);
    if (!binding) return false;
    if (binding.isMockVerification && options.allowMockVerification !== true) return false;
    const normalizedCurrent = normalizeRecipientPhone(currentPhone);
    return Boolean(normalizedCurrent && normalizedCurrent === binding.normalizedPhone);
  }

  /**
   * Clears temporary verification whenever an employee changes their phone number.
   */
  clearVerificationIfPhoneChanged(companyId: string, userId: string, newPhone: string): boolean {
    const key = this.memberKey(companyId, userId);
    const existing = this.verifiedBindings.get(key);
    if (!existing) return false;
    const nextDigits = normalizeRecipientPhone(newPhone);
    if (existing.normalizedPhone !== nextDigits) {
      this.verifiedBindings.delete(key);
      return true;
    }
    return false;
  }

  clearVerification(companyId: string, userId: string): void {
    this.verifiedBindings.delete(this.memberKey(companyId, userId));
  }

  getTemporarilyVerifiedUserIds(
    companyId: string,
    options: { allowMockVerification?: boolean } = {}
  ): string[] {
    const out: string[] = [];
    for (const binding of this.verifiedBindings.values()) {
      if (binding.companyId !== companyId) continue;
      if (binding.isMockVerification && options.allowMockVerification !== true) continue;
      out.push(binding.userId);
    }
    return out;
  }

  hasSuccessfulDispatch(companyId: string, alertId: string, userId: string): boolean {
    const rec = this.dispatches.get(this.dispatchKey(companyId, alertId, userId));
    if (!rec) return false;
    return rec.status === 'sent' || rec.status === 'delivered' || rec.status === 'read';
  }

  recordDispatch(input: {
    companyId: string;
    alertId: string;
    departmentId: string;
    userId: string;
    phone: string;
    providerMessageId: string;
    status: TempDispatchRecord['status'];
    deliveryMode: MetaDeliveryMode;
    attempts: number;
    errorCode?: string;
    errorDetails?: string;
  }): TempDispatchRecord {
    const dedupeKey = this.dispatchKey(input.companyId, input.alertId, input.userId);
    const existing = this.dispatches.get(dedupeKey);
    if (existing?.providerMessageId && existing.providerMessageId !== input.providerMessageId) {
      this.wamidIndex.delete(existing.providerMessageId);
    }

    const record: TempDispatchRecord = {
      dedupeKey,
      companyId: input.companyId,
      alertId: input.alertId,
      departmentId: input.departmentId,
      userId: input.userId,
      maskedPhone: maskPhoneNumber(input.phone),
      providerMessageId: input.providerMessageId,
      status: input.status,
      deliveryMode: input.deliveryMode,
      attempts: input.attempts,
      errorCode: input.errorCode || '',
      errorDetails: this.sanitizeDetail(input.errorDetails || ''),
      updatedAt: new Date().toISOString(),
    };

    if (this.dispatches.size >= this.maxDispatches && !this.dispatches.has(dedupeKey)) {
      const oldestKey = this.dispatches.keys().next().value;
      if (oldestKey) {
        const removed = this.dispatches.get(oldestKey);
        if (removed?.providerMessageId) {
          this.wamidIndex.delete(removed.providerMessageId);
        }
        this.dispatches.delete(oldestKey);
      }
    }

    this.dispatches.set(dedupeKey, record);
    if (record.providerMessageId) {
      this.wamidIndex.set(record.providerMessageId, dedupeKey);
    }
    return record;
  }

  /**
   * Correlates a verified Meta webhook delivery-status event back to an in-memory dispatch record.
   * Never creates or modifies email acknowledgement state.
   */
  applyWebhookStatus(input: {
    providerMessageId: string;
    status: MetaWebhookDeliveryStatus;
    recipientMasked?: string;
    timestamp?: string;
    errorCode?: string;
    errorTitle?: string;
  }): { matched: boolean; record?: TempDispatchRecord } {
    const dedupeKey = this.wamidIndex.get(input.providerMessageId);
    if (!dedupeKey) {
      return { matched: false };
    }
    const rec = this.dispatches.get(dedupeKey);
    if (!rec) {
      return { matched: false };
    }

    // Never downgrade 'read' back to 'delivered'/'sent' due to out-of-order webhooks
    const rank: Record<string, number> = {
      queued: 0,
      sent: 1,
      delivered: 2,
      read: 3,
      failed: 4,
    };
    const nextRank = rank[input.status] ?? 0;
    const prevRank = rank[rec.status] ?? 0;
    if (input.status === 'failed' || nextRank >= prevRank) {
      rec.status = input.status;
    }
    if (input.errorCode) rec.errorCode = input.errorCode;
    if (input.errorTitle) rec.errorDetails = this.sanitizeDetail(input.errorTitle);
    rec.updatedAt = input.timestamp || new Date().toISOString();

    this.logEvent({
      companyId: rec.companyId,
      action: 'webhook_status',
      actorUid: 'meta_webhook',
      targetUid: rec.userId,
      departmentId: rec.departmentId,
      phone: input.recipientMasked || rec.maskedPhone,
      deliveryMode: rec.deliveryMode,
      details: `Temporary webhook status "${input.status}" recorded for alert ${rec.alertId}.`,
    });

    return { matched: true, record: rec };
  }

  getSnapshotForCompany(
    companyId: string,
    viewerUserId: string,
    options: { includeAdminDetails: boolean }
  ): TempDevStateSnapshot {
    const selfBinding = this.getTemporaryVerification(companyId, viewerUserId);
    const base: TempDevStateSnapshot = {
      persistenceMode: PERSISTENCE_MODE,
      persistent: false,
      singleInstanceOnly: true,
      resetsOnRestart: true,
      notice: SINGLE_INSTANCE_NOTICE,
      serverStartedAt: this.serverStartedAt,
      selfVerification: selfBinding
        ? { ...selfBinding, normalizedPhone: '' } // never echo raw phone back from dev-state
        : null,
    };

    if (!options.includeAdminDetails) {
      return base;
    }

    const verifiedMembers = Array.from(this.verifiedBindings.values())
      .filter((b) => b.companyId === companyId)
      .map(({ normalizedPhone: _omit, ...safe }) => safe);

    const dispatchRecords = Array.from(this.dispatches.values())
      .filter((d) => d.companyId === companyId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    const events = this.events.filter((e) => e.companyId === companyId);

    return {
      ...base,
      verifiedMembers,
      dispatchRecords,
      webhookStatuses: dispatchRecords
        .filter((d) => Boolean(d.providerMessageId))
        .map((d) => ({
          providerMessageId: d.providerMessageId,
          status: d.status,
          alertId: d.alertId,
          departmentId: d.departmentId,
          userId: d.userId,
          maskedPhone: d.maskedPhone,
          errorCode: d.errorCode,
          errorDetails: d.errorDetails,
          updatedAt: d.updatedAt,
        })),
      events,
    };
  }
}

export const defaultTempDevStateStore = new TempDevStateStore();
