import Dexie, { type Table } from 'dexie';
import type { MenuItem } from '../../store/slices/menuSlice';
import type { Customer } from '../../api/customer.api';
import {
  isAgentAvailable,
  agentListOutbox,
  agentQueueInvoice,
  agentGetOutboxEntry,
  agentUpdateOutbox,
  agentRemoveOutbox,
  agentCountOutbox,
  agentSyncNow,
} from './agentOutbox';

/**
 * IndexedDB store for POS offline mode (Dexie).
 *
 * Deliberately tiny surface: the POS menu snapshot, the customer snapshot,
 * the invoice outbox, and small key/value metadata (the offline permit).
 * Nothing else in the app is allowed to work offline, so nothing else is
 * stored here.
 */

export interface CachedMenuRecord {
  restaurantId: string;
  items: MenuItem[];
  categories: string[];
  cachedAt: string;
}

export interface CachedCustomersRecord {
  restaurantId: string;
  customers: Customer[];
  cachedAt: string;
}

export interface OfflinePaymentInstruction {
  clientId: string;
  amount: number;
  method: 'CASH';
  tipAmount?: number;
}

export interface OutboxInvoice {
  /** Idempotency key: also the order payload's clientId/clientRef. */
  clientRef: string;
  restaurantId: string;
  /** The exact order object the online path hands to orderApi.createOrder. */
  payload: Record<string, any>;
  /** Optional cash settlement to replay after the order syncs. */
  payment: OfflinePaymentInstruction | null;
  createdAt: string;
  /** Visibly temporary invoice number, e.g. OFF-9F3K2Q. */
  tempNumber: string;
  status: 'PENDING' | 'SYNCING' | 'FAILED';
  /** When the current SYNCING flip happened (ISO). Stamped by the sync
   *  engine on every flip; used to tell a live replay apart from an
   *  orphaned SYNCING left behind by a page that died mid-flush. Entries
   *  written before stamping existed have no value here. */
  syncingSince?: string;
  attempts: number;
  lastError?: string;
}

export interface StoredPermit {
  restaurantId: string;
  offlineEnabled: boolean;
  permit: string | null;
  issuedAt: string | null;
  expiresAt: string | null;
  serverTime: string;
  /** Local clock reading when the permit was fetched. */
  fetchedAtLocalMs: number;
  /** serverTime - local time at fetch, for display/sanity checks. */
  serverTimeOffsetMs: number;
}

interface MetaRecord {
  key: string;
  value: any;
}

const DB_NAME = 'restaurant-pos-offline';

class OfflineDatabase extends Dexie {
  menuCache!: Table<CachedMenuRecord, string>;
  customersCache!: Table<CachedCustomersRecord, string>;
  outbox!: Table<OutboxInvoice, string>;
  meta!: Table<MetaRecord, string>;

  constructor() {
    super(DB_NAME);
    this.version(1).stores({
      menuCache: 'restaurantId',
      customersCache: 'restaurantId',
      outbox: 'clientRef, restaurantId, status, createdAt',
      meta: 'key',
    });
  }
}

// `let`, not `const`: the legacy-schema repair below replaces the instance
// after deleting a legacy database (see repairLegacyOutboxSchema for why a
// fresh instance is required). All helpers in this module read the binding
// at call time, so they transparently pick up the replacement.
export let offlineDb = new OfflineDatabase();

// ---- Legacy schema repair ---------------------------------------------------
//
// The retired offline implementation (removed before this feature was
// rebuilt) used the SAME database name but a different outbox: an
// auto-increment '++seq' primary key holding operation records instead of
// invoices, at native versions 1–2. A browser that ran that implementation
// keeps its database, and IndexedDB cannot change a store's primary key in
// place — Dexie opens such a database with a schema-diff workaround that
// adds the missing stores (menu/permit keep working) but leaves the outbox
// keyed by 'seq'. In that state outbox reads (toArray) work, so queued
// invoices render and sync replays them, but every KEYED access
// (get/update/delete by clientRef) silently misses: pending invoices
// refuse to edit or delete ("no longer queued"), SYNCING flips never
// land, and synced entries are never removed. A database left at the
// retired implementation's version 1 is worse: opening it fails outright
// with an UpgradeError, because the primary-key change cannot even be
// patched around.
//
// ensureOfflineDbReady() detects both states on first use and repairs
// them: the salvageable contents (menu snapshot, customer snapshot,
// permit metadata, and every invoice-shaped outbox row) are read out, the
// database is recreated with the declared schema, and the salvaged rows
// are written back — so invoices queued on a broken-schema database
// become fully editable/syncable again without clearing browser storage.
// Retired operation records (no clientRef) cannot be replayed by this
// implementation and are dropped, with a console warning.

let readyPromise: Promise<void> | null = null;

export function ensureOfflineDbReady(): Promise<void> {
  if (!readyPromise) {
    readyPromise = repairLegacyOutboxSchema().catch((err) => {
      // The repair must never take the POS down with it: log and let the
      // data helpers surface their own errors to their existing handlers.
      console.warn('Offline DB schema check/repair failed:', err);
    });
  }
  return readyPromise;
}

function isPrimaryKeyUpgradeError(err: any): boolean {
  const text = `${err?.name || ''} ${err?.message || ''}`;
  return err?.name === 'UpgradeError' || /changing primary key/i.test(text);
}

/**
 * Delete the database and reopen it from a FRESH OfflineDatabase instance.
 * Reusing the old instance does not work: when Dexie opens a legacy
 * database it adopts the installed (legacy) schema into that instance's
 * schema model, so a delete + reopen on the same instance recreates the
 * outbox with the legacy 'seq' primary key again (verified against
 * Dexie 4.4). A fresh instance starts from the declared schema.
 */
async function recreateDatabase(): Promise<void> {
  try {
    offlineDb.close();
  } catch {
    // Not open — nothing to close.
  }
  await Dexie.delete(DB_NAME);
  offlineDb = new OfflineDatabase();
  await offlineDb.open();
}

async function repairLegacyOutboxSchema(): Promise<void> {
  try {
    if (!offlineDb.isOpen()) await offlineDb.open();
  } catch (err: any) {
    if (!isPrimaryKeyUpgradeError(err)) throw err;
    // Unopenable legacy database. It can only contain retired-implementation
    // records — the current code could never open it, so no current invoice
    // was ever written to it. Recreate it empty with the declared schema.
    console.warn(
      'Offline DB was created by the retired offline implementation and cannot be opened; recreating it.'
    );
    await recreateDatabase();
    return;
  }

  const backend: any = offlineDb.backendDB();
  if (!backend) return;
  const storeNames: string[] = Array.from(backend.objectStoreNames || []);
  if (!storeNames.includes('outbox')) return;
  let keyPath: unknown;
  try {
    const tx = backend.transaction('outbox', 'readonly');
    keyPath = tx.objectStore('outbox').keyPath;
  } catch {
    return;
  }
  if (keyPath === 'clientRef') return; // healthy schema — nothing to do

  // Legacy outbox keyed by something else (the retired 'seq'): salvage the
  // rows this implementation owns, rebuild, and write them back.
  const [outboxRows, menuRows, metaRows, customerRows] = await Promise.all([
    offlineDb.outbox.toArray().catch(() => [] as OutboxInvoice[]),
    offlineDb.menuCache.toArray().catch(() => [] as CachedMenuRecord[]),
    offlineDb.meta.toArray().catch(() => [] as MetaRecord[]),
    offlineDb.customersCache.toArray().catch(() => [] as CachedCustomersRecord[]),
  ]);
  const invoices = outboxRows.filter(
    (row: any) =>
      row &&
      typeof row.clientRef === 'string' &&
      row.clientRef.length > 0 &&
      row.payload &&
      typeof row.payload === 'object'
  ) as OutboxInvoice[];
  const dropped = outboxRows.length - invoices.length;
  console.warn(
    `Offline DB outbox was created by the retired offline implementation (primary key '${String(
      keyPath
    )}'); rebuilding it with the current schema. Salvaged ${invoices.length} queued invoice(s)` +
      (dropped > 0 ? `; dropped ${dropped} retired record(s) that cannot be replayed.` : '.')
  );
  await recreateDatabase();
  if (menuRows.length) await offlineDb.menuCache.bulkPut(menuRows);
  if (metaRows.length) await offlineDb.meta.bulkPut(metaRows);
  if (customerRows.length) await offlineDb.customersCache.bulkPut(customerRows);
  if (invoices.length) await offlineDb.outbox.bulkPut(invoices);
}

// ---- Menu cache -----------------------------------------------------------

export async function saveMenuCache(record: CachedMenuRecord): Promise<void> {
  await ensureOfflineDbReady();
  await offlineDb.menuCache.put(record);
}

export async function getMenuCache(restaurantId: string): Promise<CachedMenuRecord | undefined> {
  await ensureOfflineDbReady();
  return offlineDb.menuCache.get(restaurantId);
}

// ---- Customers cache --------------------------------------------------------

export async function saveCustomersCache(record: CachedCustomersRecord): Promise<void> {
  await ensureOfflineDbReady();
  await offlineDb.customersCache.put(record);
}

export async function getCustomersCache(
  restaurantId: string
): Promise<CachedCustomersRecord | undefined> {
  await ensureOfflineDbReady();
  return offlineDb.customersCache.get(restaurantId);
}

// ---- Outbox ---------------------------------------------------------------

export function makeTempInvoiceNumber(clientRef: string): string {
  return `OFF-${clientRef.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase()}`;
}

export class OfflineStorageError extends Error {
  constructor(message: string, public cause?: unknown) {
    super(message);
    this.name = 'OfflineStorageError';
  }
}

function isQuotaError(err: any): boolean {
  const name = String(err?.name || '');
  const msg = String(err?.message || '');
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    /quota/i.test(name) ||
    /quota/i.test(msg)
  );
}

async function putLocalOutbox(entry: OutboxInvoice): Promise<void> {
  await ensureOfflineDbReady();
  try {
    await offlineDb.outbox.put(entry);
  } catch (err) {
    if (isQuotaError(err)) {
      throw new OfflineStorageError(
        'Device storage is full, so this offline sale could not be saved. Free up browser storage or connect to the internet, then try again.',
        err
      );
    }
    throw new OfflineStorageError(
      'Could not save this offline sale on this device. Please try again or connect to the internet.',
      err
    );
  }
  void requestPersistentStorage();
}

async function listLocalOutbox(restaurantId?: string): Promise<OutboxInvoice[]> {
  await ensureOfflineDbReady();
  const rows = await offlineDb.outbox.toArray();
  const scoped = restaurantId ? rows.filter((row) => row.restaurantId === restaurantId) : rows;
  return scoped.sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')));
}

export async function queueInvoice(entry: OutboxInvoice): Promise<void> {
  // Prefer the local print-agent outbox (disk-backed, survives browser
  // clearing and can sync even when the POS tab is closed) when available.
  try {
    if (await isAgentAvailable()) {
      await agentQueueInvoice(entry);
      // Remove any stale local duplicate so we don't end up with split-brain.
      try { await ensureOfflineDbReady(); await offlineDb.outbox.delete(entry.clientRef); } catch {}
      return;
    }
  } catch {
    // fall back to browser storage
  }
  await putLocalOutbox(entry);
}

/** Migrate any browser-stored outbox entries into the agent outbox (idempotent). */
export async function migrateLocalOutboxToAgent(restaurantId?: string): Promise<number> {
  let agentOk = false;
  try { agentOk = await isAgentAvailable(); } catch { agentOk = false; }
  if (!agentOk) return 0;
  const local = await listLocalOutbox(restaurantId).catch(() => [] as OutboxInvoice[]);
  let moved = 0;
  for (const entry of local) {
    try {
      await agentQueueInvoice(entry);
      await ensureOfflineDbReady();
      await offlineDb.outbox.delete(entry.clientRef);
      moved += 1;
    } catch {
      // keep local copy; we'll retry later
    }
  }
  return moved;
}

export async function listOutbox(restaurantId?: string): Promise<OutboxInvoice[]> {
  // Merge agent (disk) and local (IndexedDB) views to avoid split-brain when
  // the agent appears/disappears between calls.
  let agentRows: OutboxInvoice[] | null = null;
  try {
    if (await isAgentAvailable()) agentRows = await agentListOutbox(restaurantId);
  } catch {
    agentRows = null;
  }
  const localRows = await listLocalOutbox(restaurantId).catch(() => [] as OutboxInvoice[]);

  if (agentRows === null) return localRows;
  if (localRows.length === 0) return agentRows;

  // Union by clientRef, prefer the agent copy; migrate local-only entries and
  // clean up local duplicates that already exist in the agent.
  const byRef = new Map<string, OutboxInvoice>();
  for (const r of agentRows) byRef.set(r.clientRef, r);
  for (const r of localRows) {
    if (!byRef.has(r.clientRef)) {
      byRef.set(r.clientRef, r);
      // best-effort migrate local-only entry into agent
      void agentQueueInvoice(r).then(async () => {
        try { await ensureOfflineDbReady(); await offlineDb.outbox.delete(r.clientRef); } catch {}
      }).catch(() => {});
    } else {
      // duplicate exists in agent; remove local copy
      void (async () => { try { await ensureOfflineDbReady(); await offlineDb.outbox.delete(r.clientRef); } catch {} })();
    }
  }
  return Array.from(byRef.values()).sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')));
}

export async function getOutboxEntry(clientRef: string): Promise<OutboxInvoice | undefined> {
  try {
    if (await isAgentAvailable()) {
      const found = await agentGetOutboxEntry(clientRef);
      if (found) return found;
      // fall through to local (may be a not-yet-migrated entry)
    }
  } catch {}
  await ensureOfflineDbReady();
  return offlineDb.outbox.get(clientRef);
}

/**
 * How long a SYNCING flip stays believable. The sync engine stamps
 * `syncingSince` when it starts replaying an entry; a single order+payment
 * replay finishes in well under this window on any working connection, so
 * an older stamp means the flush that owned it is gone (its page was
 * closed, reloaded or killed mid-request — the PENDING restore in the
 * flush's catch block never runs for a dead page). Entries with no stamp
 * predate stamping and are treated the same way: not live.
 *
 * Recovery is safe even in the worst case: replay is idempotent — the
 * server dedupes the order and the payment on their clientIds — so an
 * entry recovered while some wedged request is still in flight cannot
 * produce a duplicate invoice.
 */
export const SYNCING_STALE_MS = 90_000;

export function isSyncingLive(entry: OutboxInvoice, now: number = Date.now()): boolean {
  if (entry.status !== 'SYNCING' || !entry.syncingSince) return false;
  const since = new Date(entry.syncingSince).getTime();
  return Number.isFinite(since) && now - since < SYNCING_STALE_MS;
}

/**
 * Reset an orphaned SYNCING entry back to PENDING. Returns the entry to
 * work with (recovered, or unchanged when it is genuinely mid-sync).
 */
export async function recoverStaleSyncingEntry(entry: OutboxInvoice): Promise<OutboxInvoice> {
  if (entry.status !== 'SYNCING' || isSyncingLive(entry)) return entry;
  await updateOutbox(entry.clientRef, { status: 'PENDING', syncingSince: undefined });
  return { ...entry, status: 'PENDING', syncingSince: undefined };
}

/** Recover every orphaned SYNCING entry (used when the sync engine starts:
 *  a fresh session has flipped nothing itself, so any stale SYNCING it
 *  finds was orphaned by a previous, dead session). */
export async function recoverStaleSyncingEntries(restaurantId?: string): Promise<void> {
  const rows = await listOutbox(restaurantId);
  for (const row of rows) {
    if (row.status === 'SYNCING') await recoverStaleSyncingEntry(row);
  }
}

export async function updateOutbox(
  clientRef: string,
  changes: Partial<OutboxInvoice>
): Promise<void> {
  let agentDone = false;
  try {
    if (await isAgentAvailable()) {
      await agentUpdateOutbox(clientRef, changes);
      agentDone = true;
    }
  } catch {}
  // Always apply to local too if it exists (handles split-brain/migration window).
  try {
    await ensureOfflineDbReady();
    const local = await offlineDb.outbox.get(clientRef);
    if (local) await offlineDb.outbox.update(clientRef, changes);
    else if (!agentDone) await offlineDb.outbox.update(clientRef, changes);
  } catch {
    // if agent handled it, local failure is non-fatal
    if (!agentDone) throw new Error('Failed to update offline outbox entry');
  }
}

export async function removeOutbox(clientRef: string): Promise<void> {
  let agentDone = false;
  try {
    if (await isAgentAvailable()) {
      await agentRemoveOutbox(clientRef);
      agentDone = true;
    }
  } catch {}
  try {
    await ensureOfflineDbReady();
    await offlineDb.outbox.delete(clientRef);
  } catch {
    if (!agentDone) throw new Error('Failed to remove offline outbox entry');
  }
}

export async function countOutbox(restaurantId?: string): Promise<number> {
  // Use merged view to avoid split-brain undercount.
  try {
    const rows = await listOutbox(restaurantId);
    return rows.length;
  } catch {
    await ensureOfflineDbReady();
    const rows = await offlineDb.outbox.toArray().catch(() => [] as OutboxInvoice[]);
    return (restaurantId ? rows.filter((row) => row.restaurantId === restaurantId) : rows).length;
  }
}

export interface OutboxStats {
  total: number;
  pending: number;
  syncing: number;
  failed: number; // pending with attempts > 0
}

export async function getOutboxStats(restaurantId?: string): Promise<OutboxStats> {
  const rows = await listOutbox(restaurantId).catch(() => [] as OutboxInvoice[]);
  let pending = 0;
  let syncing = 0;
  let failed = 0;
  for (const row of rows) {
    if (row.status === 'SYNCING') syncing += 1;
    else if (row.status === 'FAILED') failed += 1;
    else {
      pending += 1;
      if ((row.attempts || 0) > 0) failed += 1;
    }
  }
  return { total: rows.length, pending, syncing, failed };
}

/** Best-effort: ask the browser to keep this origin's storage durable. */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) return false;
    const already = await navigator.storage.persisted().catch(() => false);
    if (already) return true;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

/** Best-effort: ask the SW to flush the outbox when connectivity returns. */
export async function requestBackgroundSync(): Promise<void> {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const reg: any = await navigator.serviceWorker.ready;
    const syncManager = reg?.sync;
    if (syncManager?.register) {
      await syncManager.register('offline-outbox-sync');
    }
  } catch {
    // Not supported (e.g. Firefox/Safari) — in-app sync remains the primary path.
  }
}

// ---- Meta / permit --------------------------------------------------------

export async function setMeta(key: string, value: any): Promise<void> {
  await ensureOfflineDbReady();
  await offlineDb.meta.put({ key, value });
}

export async function getMeta<T = any>(key: string): Promise<T | undefined> {
  await ensureOfflineDbReady();
  const row = await offlineDb.meta.get(key);
  return row?.value as T | undefined;
}

export async function savePermit(record: StoredPermit): Promise<void> {
  await setMeta(`permit:${record.restaurantId}`, record);
}

export async function getPermit(restaurantId: string): Promise<StoredPermit | undefined> {
  return getMeta<StoredPermit>(`permit:${restaurantId}`);
}
