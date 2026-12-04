import { api } from '../api';
import { getPermit, savePermit, type StoredPermit } from './db';

export type PermitBlockReason = 'ok' | 'missing' | 'disabled' | 'expired' | 'clock';

export interface PermitEvaluation {
  allowed: boolean;
  reason: PermitBlockReason;
  offlineEnabled: boolean;
  expiresAt: string | null;
}

/** Fetch a fresh permit from the server (the POS "check-in") and store it. */
export async function refreshOfflinePermit(restaurantId: string): Promise<StoredPermit> {
  const res: any = await api.get('/offline/permit');
  const fetchedAtLocalMs = Date.now();
  const record: StoredPermit = {
    restaurantId,
    offlineEnabled: Boolean(res?.offlineEnabled),
    permit: res?.permit ?? null,
    issuedAt: res?.issuedAt ?? null,
    expiresAt: res?.expiresAt ?? null,
    serverTime: res?.serverTime || new Date().toISOString(),
    fetchedAtLocalMs,
    serverTimeOffsetMs: res?.serverTime ? Date.parse(res.serverTime) - fetchedAtLocalMs : 0,
  };
  await savePermit(record);
  return record;
}

/**
 * Decide whether offline selling is allowed right now from a stored permit.
 *
 * Expiry is computed from elapsed local time since the fetch plus the server
 * time at fetch, instead of trusting the local wall clock's absolute value.
 * If the local clock reads earlier than the fetch moment, it was moved
 * backwards after check-in; be conservative and refuse (reason 'clock')
 * rather than risk extending a permit beyond its 24 hours.
 */
export function evaluatePermit(
  record: StoredPermit | undefined,
  nowLocalMs: number = Date.now()
): PermitEvaluation {
  if (!record) {
    return { allowed: false, reason: 'missing', offlineEnabled: false, expiresAt: null };
  }
  if (!record.offlineEnabled || !record.permit) {
    return {
      allowed: false,
      reason: 'disabled',
      offlineEnabled: false,
      expiresAt: record.expiresAt,
    };
  }
  if (nowLocalMs < record.fetchedAtLocalMs - 5 * 60 * 1000) {
    return {
      allowed: false,
      reason: 'clock',
      offlineEnabled: true,
      expiresAt: record.expiresAt,
    };
  }
  const serverNowMs = Date.parse(record.serverTime) + (nowLocalMs - record.fetchedAtLocalMs);
  if (record.expiresAt && serverNowMs >= Date.parse(record.expiresAt)) {
    return {
      allowed: false,
      reason: 'expired',
      offlineEnabled: true,
      expiresAt: record.expiresAt,
    };
  }
  return { allowed: true, reason: 'ok', offlineEnabled: true, expiresAt: record.expiresAt };
}

export async function getPermitEvaluation(restaurantId: string): Promise<PermitEvaluation> {
  return evaluatePermit(await getPermit(restaurantId));
}

export const OFFLINE_PERMIT_EXPIRED_MESSAGE =
  'Offline permit expired — connect to the internet to continue';
