import Dexie, { type Table } from 'dexie';
import type { MenuItem } from '../../store/slices/menuSlice';

/**
 * IndexedDB store for POS offline mode (Dexie).
 *
 * Deliberately tiny surface: the POS menu snapshot, the invoice outbox, and
 * small key/value metadata (the offline permit). Nothing else in the app is
 * allowed to work offline, so nothing else is stored here.
 */

export interface CachedMenuRecord {
  restaurantId: string;
  items: MenuItem[];
  categories: string[];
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
  status: 'PENDING' | 'SYNCING';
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

class OfflineDatabase extends Dexie {
  menuCache!: Table<CachedMenuRecord, string>;
  outbox!: Table<OutboxInvoice, string>;
  meta!: Table<MetaRecord, string>;

  constructor() {
    super('restaurant-pos-offline');
    this.version(1).stores({
      menuCache: 'restaurantId',
      outbox: 'clientRef, restaurantId, status, createdAt',
      meta: 'key',
    });
  }
}

export const offlineDb = new OfflineDatabase();

// ---- Menu cache -----------------------------------------------------------

export async function saveMenuCache(record: CachedMenuRecord): Promise<void> {
  await offlineDb.menuCache.put(record);
}

export async function getMenuCache(restaurantId: string): Promise<CachedMenuRecord | undefined> {
  return offlineDb.menuCache.get(restaurantId);
}

// ---- Outbox ---------------------------------------------------------------

export function makeTempInvoiceNumber(clientRef: string): string {
  return `OFF-${clientRef.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6).toUpperCase()}`;
}

export async function queueInvoice(entry: OutboxInvoice): Promise<void> {
  await offlineDb.outbox.put(entry);
}

export async function listOutbox(restaurantId?: string): Promise<OutboxInvoice[]> {
  const rows = restaurantId
    ? await offlineDb.outbox.where('restaurantId').equals(restaurantId).toArray()
    : await offlineDb.outbox.toArray();
  return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function updateOutbox(
  clientRef: string,
  changes: Partial<OutboxInvoice>
): Promise<void> {
  await offlineDb.outbox.update(clientRef, changes);
}

export async function removeOutbox(clientRef: string): Promise<void> {
  await offlineDb.outbox.delete(clientRef);
}

export async function countOutbox(restaurantId?: string): Promise<number> {
  if (!restaurantId) return offlineDb.outbox.count();
  return offlineDb.outbox.where('restaurantId').equals(restaurantId).count();
}

// ---- Meta / permit --------------------------------------------------------

export async function setMeta(key: string, value: any): Promise<void> {
  await offlineDb.meta.put({ key, value });
}

export async function getMeta<T = any>(key: string): Promise<T | undefined> {
  const row = await offlineDb.meta.get(key);
  return row?.value as T | undefined;
}

export async function savePermit(record: StoredPermit): Promise<void> {
  await setMeta(`permit:${record.restaurantId}`, record);
}

export async function getPermit(restaurantId: string): Promise<StoredPermit | undefined> {
  return getMeta<StoredPermit>(`permit:${restaurantId}`);
}
