import { test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';

import {
  getOfflinePermit,
  verifyOfflinePermit,
  OFFLINE_PERMIT_TTL_SECONDS,
} from '../src/services/offline.service';
import { FEATURES } from '../src/permissions';
import { MODULE_PRESETS } from '../src/services/feature.service';
import { checkDiscountPermission } from '../src/routes/order.routes';

const SECRET = 'offline-test-secret-with-at-least-32-characters';
// Keep the fixture relative to the real clock: the permit is signed with a
// 24-hour expiry and is verified against the current time below.
const NOW = new Date(Date.now() - 60_000);

test('offline is a platform-controlled feature and is absent from module presets', () => {
  assert.equal(FEATURES.includes('offline'), true);
  assert.equal(MODULE_PRESETS.starter.includes('offline' as any), false);
  assert.equal(MODULE_PRESETS.standard.includes('offline' as any), false);
  assert.equal(MODULE_PRESETS.full.includes('offline' as any), false);
});

test('offline permit is issued for the configured TTL when the feature is enabled', async () => {
  const result = await getOfflinePermit('restaurant-1', {
    now: NOW,
    secret: SECRET,
    isOfflineEnabled: async (restaurantId) => restaurantId === 'restaurant-1',
  });

  assert.equal(result.offlineEnabled, true);
  assert.ok(result.permit);
  assert.equal(result.issuedAt, NOW.toISOString());
  assert.equal(
    result.expiresAt,
    new Date(NOW.getTime() + OFFLINE_PERMIT_TTL_SECONDS * 1000).toISOString()
  );
  // Default is a short revocation window (2 hours) unless overridden by env.
  assert.equal(OFFLINE_PERMIT_TTL_SECONDS, Number(process.env.OFFLINE_PERMIT_TTL_SECONDS || 2 * 60 * 60) >= 5 * 60 ? Math.floor(Number(process.env.OFFLINE_PERMIT_TTL_SECONDS || 2 * 60 * 60)) : 2 * 60 * 60);
  assert.equal(result.serverTime, NOW.toISOString());

  const decoded = jwt.verify(result.permit!, SECRET) as any;
  assert.equal(decoded.type, 'offline-permit');
  assert.equal(decoded.restaurantId, 'restaurant-1');
  assert.equal(decoded.offlineEnabled, true);
  assert.equal(decoded.exp - decoded.iat, OFFLINE_PERMIT_TTL_SECONDS);
  assert.equal(verifyOfflinePermit(result.permit!, 'restaurant-1', { secret: SECRET }), true);
  assert.equal(verifyOfflinePermit(result.permit!, 'restaurant-2', { secret: SECRET }), false);
});

test('offline permit is refused when the feature is disabled', async () => {
  const result = await getOfflinePermit('restaurant-1', {
    now: NOW,
    secret: SECRET,
    isOfflineEnabled: async () => false,
  });

  assert.deepEqual(result, {
    offlineEnabled: false,
    permit: null,
    issuedAt: null,
    expiresAt: NOW.toISOString(),
    serverTime: NOW.toISOString(),
  });
});

test('checkDiscountPermission allows POST with zero discount fields for staff without orders.discount', () => {
  let nextCalled = false;
  let statusCode = 200;
  const req: any = {
    method: 'POST',
    user: { role: 'CASHIER', isOwnerRole: false, permissions: ['orders.create'] },
    body: { discountPercent: 0, discountAmount: 0 },
  };
  const res: any = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json() {
      return this;
    },
  };

  checkDiscountPermission(req, res, () => {
    nextCalled = true;
  });

  assert.equal(nextCalled, true);
  assert.equal(statusCode, 200);
});

test('checkDiscountPermission blocks POST with positive discount and PATCH with zero discount for staff without orders.discount', () => {
  const run = (method: string, body: Record<string, any>) => {
    let nextCalled = false;
    let statusCode = 200;
    const req: any = {
      method,
      user: { role: 'CASHIER', isOwnerRole: false, permissions: ['orders.create', 'orders.update'] },
      body,
    };
    const res: any = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json() {
        return this;
      },
    };
    checkDiscountPermission(req, res, () => {
      nextCalled = true;
    });
    return { nextCalled, statusCode };
  };

  assert.deepEqual(run('POST', { discountPercent: 10, discountAmount: 100 }), {
    nextCalled: false,
    statusCode: 403,
  });
  assert.deepEqual(run('PATCH', { discountPercent: 0, discountAmount: 0 }), {
    nextCalled: false,
    statusCode: 403,
  });
});
