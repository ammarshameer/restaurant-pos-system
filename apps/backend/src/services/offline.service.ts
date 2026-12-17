import jwt from 'jsonwebtoken';
import { JWT_SECRET } from '../config/secrets';
import { hasFeature } from './feature.service';

const DEFAULT_OFFLINE_PERMIT_TTL_SECONDS = 2 * 60 * 60; // 2 hours (safer revocation window)
export const OFFLINE_PERMIT_TTL_SECONDS = (() => {
  const raw = Number(process.env.OFFLINE_PERMIT_TTL_SECONDS || DEFAULT_OFFLINE_PERMIT_TTL_SECONDS);
  if (!Number.isFinite(raw) || raw < 5 * 60) return DEFAULT_OFFLINE_PERMIT_TTL_SECONDS;
  return Math.floor(raw);
})();

export interface OfflinePermitResult {
  offlineEnabled: boolean;
  permit: string | null;
  issuedAt: string | null;
  expiresAt: string | null;
  serverTime: string;
}

type OfflineFeatureChecker = (restaurantId: string) => Promise<boolean>;

/**
 * Issue the short-lived check-in permit that authorises POS offline sales.
 *
 * The entitlement itself lives in TenantFeature (`offline`) and can only be
 * changed through the platform routes, whose update endpoint requires a
 * SUPER_ADMIN platform token. Tenant users can read a permit for their own
 * restaurant, but they cannot mint one when the feature is off: in that case
 * no token is returned and expiresAt is the current server time, so a client
 * evaluating the response can never treat it as a usable permit.
 */
export async function getOfflinePermit(
  restaurantId: string,
  options: {
    now?: Date;
    secret?: string;
    isOfflineEnabled?: OfflineFeatureChecker;
  } = {}
): Promise<OfflinePermitResult> {
  if (!restaurantId || !restaurantId.trim()) {
    throw new Error('restaurantId is required to issue an offline permit');
  }

  const now = options.now ?? new Date();
  const serverTime = now.toISOString();
  const enabled = await (
    options.isOfflineEnabled ?? ((id: string) => hasFeature(id, 'offline'))
  )(restaurantId);

  if (!enabled) {
    return {
      offlineEnabled: false,
      permit: null,
      issuedAt: null,
      expiresAt: serverTime,
      serverTime,
    };
  }

  const expiresAt = new Date(now.getTime() + OFFLINE_PERMIT_TTL_SECONDS * 1000);
  const permit = jwt.sign(
    {
      type: 'offline-permit',
      restaurantId,
      offlineEnabled: true,
      iat: Math.floor(now.getTime() / 1000),
    },
    options.secret ?? JWT_SECRET,
    {
      subject: restaurantId,
      expiresIn: OFFLINE_PERMIT_TTL_SECONDS,
    }
  );

  return {
    offlineEnabled: true,
    permit,
    issuedAt: serverTime,
    expiresAt: expiresAt.toISOString(),
    serverTime,
  };
}

/** Verify a permit previously issued by getOfflinePermit. */
export function verifyOfflinePermit(
  permit: string,
  restaurantId: string,
  options: { secret?: string } = {}
): boolean {
  try {
    const decoded = jwt.verify(permit, options.secret ?? JWT_SECRET) as any;
    return (
      decoded?.type === 'offline-permit' &&
      decoded?.restaurantId === restaurantId &&
      decoded?.offlineEnabled === true
    );
  } catch {
    return false;
  }
}
