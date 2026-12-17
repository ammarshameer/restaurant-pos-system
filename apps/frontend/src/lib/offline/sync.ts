import { orderApi } from '../../api/order.api';
import { paymentApi } from '../../api/payment.api';
import { isOnline } from '../connectivity';
import { getAccessToken, getCurrentRestaurantId } from '../session';
import {
  countOutbox,
  getOutboxStats,
  listOutbox,
  migrateLocalOutboxToAgent,
  recoverStaleSyncingEntries,
  removeOutbox,
  requestBackgroundSync,
  requestPersistentStorage,
  updateOutbox,
} from './db';
import { isAgentAvailable, agentSyncNow } from './agentOutbox';
import { refreshMenuCache } from './menuCache';
import { refreshCustomersCache } from './customersCache';
import { refreshInvoicesCache } from './invoicesCache';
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
  failed?: string;
}

export async function flushOfflineOutbox(): Promise<FlushResult> {
  const restaurantId = getCurrentRestaurantId();
  if (!restaurantId) return { synced: 0, remaining: 0 };
  if (flushing) return { synced: 0, remaining: await countOutbox(restaurantId) };
  if (!isOnline()) return { synced: 0, remaining: await countOutbox(restaurantId) };

  // If the local Go agent is available, let it sync its disk-backed outbox.
  // The agent can also sync in the background when this tab is closed.
  // IMPORTANT: also migrate/flush any browser-stored (IndexedDB) entries to
  // avoid split-brain where sales saved while agent was down become invisible.
  let agentAvailable = false;
  try { agentAvailable = await isAgentAvailable(); } catch { agentAvailable = false; }
  if (agentAvailable) {
    // Refresh permit from the frontend too so revocation takes effect on
    // online check-in even when the agent owns the outbox sync.
    try {
      const permit = await refreshOfflinePermit(restaurantId);
      if (!permit.offlineEnabled && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('offline-permit-revoked', { detail: { restaurantId } }));
      }
    } catch {
      // best-effort
    }
    const token = getAccessToken() || undefined;
    const envUrl = ((import.meta as any).env?.VITE_API_URL || '').trim();
    const backendUrl = envUrl
      ? (envUrl.startsWith('http') ? envUrl : `${window.location.origin}${envUrl.startsWith('/') ? '' : '/'}${envUrl}`)
      : `${window.location.origin}/api`;
    try {
      // Migrate browser-stored entries into the agent only when we can give the
      // agent a usable sync config/token; otherwise keep local entries so the
      // browser-side fallback can still sync them.
      if (token) {
        try { await migrateLocalOutboxToAgent(restaurantId); } catch {}
      }
      const res = await agentSyncNow({ backendUrl, restaurantId, syncToken: token || undefined });
      const remaining = res.remaining ?? (await countOutbox(restaurantId).catch(() => 0));
      // If agent couldn't sync (not configured / auth expired) but we still
      // have local entries, fall through to browser-side sync below.
      if (!res.failed) {
        // Agent synced fine; try to migrate any remaining local leftovers now.
        try { await migrateLocalOutboxToAgent(restaurantId); } catch {}
        if ((res.synced || 0) > 0 || remaining === 0) {
          try { await refreshMenuCache(restaurantId); } catch {}
          try { await refreshCustomersCache(restaurantId); } catch {}
          try { await refreshInvoicesCache(restaurantId); } catch {}
        }
        const finalRemaining = await countOutbox(restaurantId).catch(() => remaining);
        if (typeof window !== 'undefined' && (res.synced || 0) > 0) {
          window.dispatchEvent(new CustomEvent('offline-outbox-synced', { detail: { synced: res.synced, remaining: finalRemaining } }));
        }
        return { synced: res.synced || 0, remaining: finalRemaining, failed: res.failed };
      }
      // Agent failed. If we didn't migrate local (no token), let browser sync local entries.
      if (!token) {
        // fall through to browser-side sync for local entries
      } else {
        // We migrated local into agent; agent owns them now (durable). Report failure.
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('offline-outbox-sync-error', { detail: { failed: res.failed, remaining } }));
          if ((res.synced || 0) > 0) window.dispatchEvent(new CustomEvent('offline-outbox-synced', { detail: { synced: res.synced, remaining } }));
        }
        return { synced: res.synced || 0, remaining, failed: res.failed };
      }
    } catch {
      // fall through to browser-side sync
    }
  }

  flushing = true;
  let synced = 0;
  let failed: string | undefined;
  try {
    // Check in first: this refreshes the 24h permit and proves the session
    // is still valid before replaying sales against it. We keep the result so
    // we can surface a revoked/disabled permit, but we still replay already-
    // queued sales (they are real sales taken on this device) — the API/auth
    // layer remains the source of truth.
    let permitDisabled = false;
    try {
      const permit = await refreshOfflinePermit(restaurantId);
      permitDisabled = !permit.offlineEnabled;
      if (permitDisabled && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('offline-permit-revoked', { detail: { restaurantId } }));
      }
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
      if (entry.status === 'FAILED') continue;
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
        const status = error?.response?.status;
        const message = error?.response?.data?.error || error?.message || 'Sync failed';
        // Auth failures mean re-login is required; keep the entry queued and
        // stop (don't spin). Transient/server errors stop to preserve FIFO.
        // Non-retryable 4xx (validation/conflict) would block the queue forever,
        // so mark them FAILED so future ticks skip them until the user edits
        // or deletes the invoice from Sale Invoices.
        const authBlocked = status === 401 || status === 403;
        const nonRetryable =
          typeof status === 'number' && status >= 400 && status < 500 && ![401, 403, 408, 429].includes(status);
        await updateOutbox(entry.clientRef, {
          status: nonRetryable ? 'FAILED' : 'PENDING',
          syncingSince: undefined,
          attempts: entry.attempts + 1,
          lastError: authBlocked
            ? `Sign in required to sync: ${message}`
            : nonRetryable
            ? `Needs review (will not retry automatically): ${message}`
            : message,
        });
        failed = message;
        if (!nonRetryable) break;
        // non-retryable: continue to next queued invoice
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
      try {
        await refreshInvoicesCache(restaurantId);
      } catch {
        // Best-effort refresh of today's invoice snapshot.
      }
    }

    const remaining = await countOutbox(restaurantId);
    if (typeof window !== 'undefined') {
      if (synced > 0) {
        window.dispatchEvent(new CustomEvent('offline-outbox-synced', { detail: { synced, remaining } }));
      }
      if (failed) {
        window.dispatchEvent(
          new CustomEvent('offline-outbox-sync-error', { detail: { failed, remaining, permitDisabled } })
        );
      }
    }
    return { synced, remaining, failed };
  } finally {
    flushing = false;
  }
}

/** Register the standing sync triggers. Safe to call more than once. */
export function startOfflineSync(): void {
  if (started || typeof window === 'undefined') return;
  started = true;

  // Ask the browser to keep offline data durable (reduces eviction risk).
  void requestPersistentStorage();
  // Register a Background Sync (where supported) so a closed tab can be woken.
  void requestBackgroundSync();

  window.addEventListener('online', () => {
    void flushOfflineOutbox();
  });

  // If the service worker Background Sync wakes us (or any SW message asks),
  // flush the outbox. This is best-effort and only supported on some browsers.
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event?.data?.type === 'OFFLINE_OUTBOX_SYNC') {
        void flushOfflineOutbox();
      }
    });
  }

  window.setInterval(() => {
    const restaurantId = getCurrentRestaurantId();
    if (!restaurantId || !isOnline()) return;
    void getOutboxStats(restaurantId).then((stats) => {
      if (stats.pending > 0) void flushOfflineOutbox();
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
