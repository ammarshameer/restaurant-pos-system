import { orderApi } from '../../api/order.api';
import { paymentApi } from '../../api/payment.api';
import { isOnline } from '../connectivity';
import { getCurrentRestaurantId } from '../session';
import {
  countOutbox,
  listOutbox,
  recoverStaleSyncingEntries,
  removeOutbox,
  updateOutbox,
} from './db';
import { refreshMenuCache } from './menuCache';
import { refreshCustomersCache } from './customersCache';
import { refreshOfflinePermit } from './permit';

/**
 * In-app sync engine for the offline invoice outbox.
 *
 * Triggers: the browser `online` event, app start (startOfflineSync), a 60s
 * interval while items are pending, and explicit calls after an offline sale.
 * A single-flight guard prevents overlapping flushes. Entries are sent FIFO;
 * the first failure stops the run so a later invoice can never overtake an
 * earlier one, and the failed entry stays queued for the next trigger.
 *
 * Replay is safe to repeat at any point: the order carries its original
 * clientId/clientRef (the server returns the existing order instead of
 * duplicating it), and the optional cash payment carries its own clientId
 * (the payments table dedupes on it as well).
 */

let flushing = false;
let started = false;

export interface FlushResult {
  synced: number;
  remaining: number;
}

export async function flushOfflineOutbox(): Promise<FlushResult> {
  const restaurantId = getCurrentRestaurantId();
  if (!restaurantId) return { synced: 0, remaining: 0 };
  if (flushing) return { synced: 0, remaining: await countOutbox(restaurantId) };
  if (!isOnline()) return { synced: 0, remaining: await countOutbox(restaurantId) };

  flushing = true;
  let synced = 0;
  try {
    // Check in first: this refreshes the 24h permit and proves the session
    // is still valid before replaying sales against it.
    try {
      await refreshOfflinePermit(restaurantId);
    } catch {
      // A failed check-in must not block sync attempts entirely; the order
      // calls below will fail on their own if the session is really gone.
    }

    let pending: Awaited<ReturnType<typeof listOutbox>>;
    try {
      pending = await listOutbox(restaurantId);
    } catch (error) {
      // A failed outbox read must be loud, not silent: callers fire-and-
      // forget this flush, so an unhandled rejection here would strand
      // every queued invoice with no trace. Entries stay queued; the next
      // trigger (online event / interval / app start) retries the read.
      console.warn('Offline sync: failed to read the outbox:', error);
      return { synced: 0, remaining: await countOutbox(restaurantId).catch(() => 0) };
    }
    for (const entry of pending) {
      // Stamp the flip: if this page dies while the replay below is in
      // flight, the catch block never restores PENDING — the stamp is how
      // a later session (or the Sale Invoices edit guard) tells this
      // orphaned SYNCING apart from a live one. See SYNCING_STALE_MS.
      await updateOutbox(entry.clientRef, {
        status: 'SYNCING',
        syncingSince: new Date().toISOString(),
      });
      try {
        const created: any = await orderApi.createOrder(entry.payload as any, restaurantId);
        if (entry.payment) {
          await paymentApi.createPayment({
            orderId: created?.id || entry.payload.id,
            clientId: entry.payment.clientId,
            amount: entry.payment.amount,
            method: 'CASH',
            tipAmount: entry.payment.tipAmount || 0,
          });
        }
        await removeOutbox(entry.clientRef);
        synced += 1;
      } catch (error: any) {
        await updateOutbox(entry.clientRef, {
          status: 'PENDING',
          syncingSince: undefined,
          attempts: entry.attempts + 1,
          lastError: error?.response?.data?.error || error?.message || 'Sync failed',
        });
        break;
      }
    }

    if (synced > 0 || pending.length === 0) {
      try {
        await refreshMenuCache(restaurantId);
      } catch {
        // Menu refresh is best-effort; the previous snapshot remains usable.
      }
      try {
        await refreshCustomersCache(restaurantId);
      } catch {
        // Same best-effort treatment as the menu snapshot.
      }
    }

    const remaining = await countOutbox(restaurantId);
    if (synced > 0 && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('offline-outbox-synced', { detail: { synced, remaining } }));
    }
    return { synced, remaining };
  } finally {
    flushing = false;
  }
}

/** Register the standing sync triggers. Safe to call more than once. */
export function startOfflineSync(): void {
  if (started || typeof window === 'undefined') return;
  started = true;

  window.addEventListener('online', () => {
    void flushOfflineOutbox();
  });

  window.setInterval(() => {
    const restaurantId = getCurrentRestaurantId();
    if (!restaurantId || !isOnline()) return;
    void countOutbox(restaurantId).then((count) => {
      if (count > 0) void flushOfflineOutbox();
    });
  }, 60 * 1000);

  // This session has flipped nothing yet, so any SYNCING entry whose stamp
  // is stale (or missing) was orphaned by a previous session that died
  // mid-flush. Reset those to PENDING before the first flush — otherwise
  // they stay locked out of editing until some flush happens to succeed.
  void (async () => {
    const restaurantId = getCurrentRestaurantId();
    if (restaurantId) {
      await recoverStaleSyncingEntries(restaurantId).catch(() => {});
    }
    void flushOfflineOutbox();
  })();
}
