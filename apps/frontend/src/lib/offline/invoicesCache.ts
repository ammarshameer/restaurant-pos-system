import { orderApi } from '../../api/order.api';
import type { Order } from '../../store/slices/orderSlice';
import type { PaginatedResponse } from '../../types/pagination';
import { getBusinessDayRange } from '../../utils/businessDay';
import { getMeta, setMeta } from './db';

const PAGE_SIZE = 100;
const MAX_CACHED_INVOICES = 500;

export interface CachedInvoicesRecord {
  restaurantId: string;
  orders: Order[];
  cachedAt: string;
}

function cacheKey(restaurantId: string): string {
  return `invoicesCache:${restaurantId}`;
}

function sortNewestFirst(orders: Order[]): Order[] {
  return [...orders].sort(
    (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
  );
}

export async function getInvoicesCache(
  restaurantId: string
): Promise<CachedInvoicesRecord | undefined> {
  return getMeta<CachedInvoicesRecord>(cacheKey(restaurantId));
}

export async function saveInvoicesCache(
  restaurantId: string,
  orders: Order[]
): Promise<CachedInvoicesRecord> {
  const deduped = new Map<string, Order>();
  for (const order of orders) {
    if (order?.id) deduped.set(order.id, order);
  }
  const trimmed = sortNewestFirst(Array.from(deduped.values())).slice(0, MAX_CACHED_INVOICES);
  const record: CachedInvoicesRecord = {
    restaurantId,
    orders: trimmed,
    cachedAt: new Date().toISOString(),
  };
  await setMeta(cacheKey(restaurantId), record);
  return record;
}

/** Merge newly fetched or created orders into the local invoice snapshot. */
export async function mergeIntoInvoicesCache(
  restaurantId: string,
  incoming: Order[]
): Promise<CachedInvoicesRecord | undefined> {
  if (!restaurantId || !incoming.length) return getInvoicesCache(restaurantId);
  const existing = await getInvoicesCache(restaurantId);
  const byId = new Map<string, Order>();
  for (const order of existing?.orders || []) {
    if (order?.id) byId.set(order.id, order);
  }
  for (const order of incoming) {
    if (order?.id) byId.set(order.id, order);
  }
  return saveInvoicesCache(restaurantId, Array.from(byId.values()));
}

export async function upsertCachedInvoice(
  restaurantId: string,
  order: Order
): Promise<void> {
  if (!restaurantId || !order?.id) return;
  await mergeIntoInvoicesCache(restaurantId, [order]);
}

export async function removeCachedInvoice(
  restaurantId: string,
  orderId: string
): Promise<void> {
  if (!restaurantId || !orderId) return;
  const existing = await getInvoicesCache(restaurantId);
  if (!existing) return;
  const next = existing.orders.filter((o) => o.id !== orderId);
  if (next.length === existing.orders.length) return;
  await saveInvoicesCache(restaurantId, next);
}

/**
 * Download today's invoices (respecting the business day start hour) and
 * snapshot them into IndexedDB so Sale Invoices continues to display today's
 * online invoices alongside newly created offline invoices when internet drops.
 */
export async function refreshInvoicesCache(
  restaurantId: string,
  businessDayStartHour = 0
): Promise<CachedInvoicesRecord | undefined> {
  if (!restaurantId) return undefined;
  const todayBounds = getBusinessDayRange('today', undefined, businessDayStartHour);
  const fetched: Order[] = [];
  let page = 1;
  let hadError = false;

  while (page <= 10) {
    const res = await orderApi.getOrdersPaginated({
      page,
      limit: PAGE_SIZE,
      restaurantId,
      startDate: todayBounds?.start.toISOString(),
      endDate: todayBounds?.end.toISOString(),
    });
    if (res.offlineError) {
      hadError = true;
      break;
    }
    fetched.push(...res.data);
    if (!res.hasMore) break;
    page += 1;
  }

  // Never overwrite a working cache if the network failed.
  if (hadError) {
    return getInvoicesCache(restaurantId);
  }

  return saveInvoicesCache(restaurantId, fetched);
}

/**
 * Serve one page of invoices from the IndexedDB snapshot when offline,
 * applying the same filter semantics as the backend orders endpoint.
 */
export async function getCachedInvoicesPage(
  restaurantId: string,
  params?: {
    page?: number;
    limit?: number;
    search?: string;
    orderType?: string;
    paymentStatus?: string;
    startDate?: Date;
    endDate?: Date;
  }
): Promise<
  PaginatedResponse<Order> & {
    totalDeliveryCharges?: number;
    deliveryOrdersCount?: number;
    totalServiceCharges?: number;
    serviceOrdersCount?: number;
    fromCache?: boolean;
  }
> {
  const page = Math.max(1, params?.page || 1);
  const limit = Math.max(1, params?.limit || 50);
  const cache = await getInvoicesCache(restaurantId);
  if (!cache || !Array.isArray(cache.orders)) {
    return {
      data: [],
      page,
      limit,
      totalCount: 0,
      hasMore: false,
      totalDeliveryCharges: 0,
      deliveryOrdersCount: 0,
      totalServiceCharges: 0,
      serviceOrdersCount: 0,
      fromCache: true,
    };
  }

  const search = (params?.search || '').trim().toLowerCase();
  const filtered = cache.orders.filter((order) => {
    if (params?.orderType && order.orderType !== params.orderType) return false;
    if (params?.paymentStatus) {
      if (params.paymentStatus === 'UDHAAR') {
        if (!order.settledToCredit) return false;
      } else if (order.paymentStatus !== params.paymentStatus) {
        return false;
      }
    }
    if (params?.startDate || params?.endDate) {
      const created = new Date(order.createdAt).getTime();
      if (params.startDate && created < params.startDate.getTime()) return false;
      if (params.endDate && created > params.endDate.getTime()) return false;
    }
    if (search) {
      const haystack = [
        String(order.orderNumber ?? ''),
        order.customerName,
        order.customerPhone,
        order.deliveryAddress,
        order.dineInTag,
        order.notes,
        ...(order.items || []).flatMap((i: any) => [i.name, i.menuItem?.name, i.deal?.name]),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(search)) return false;
    }
    return true;
  });

  let totalDeliveryCharges = 0;
  let deliveryOrdersCount = 0;
  let totalServiceCharges = 0;
  let serviceOrdersCount = 0;
  for (const order of filtered) {
    const del = Number(order.deliveryCharge || 0);
    if (order.orderType === 'DELIVERY' && del > 0) {
      totalDeliveryCharges += del;
      deliveryOrdersCount += 1;
    }
    const svc = Number(order.serviceCharge || 0);
    if (order.orderType === 'DINE_IN' && svc > 0) {
      totalServiceCharges += svc;
      serviceOrdersCount += 1;
    }
  }

  const totalCount = filtered.length;
  const start = (page - 1) * limit;
  return {
    data: filtered.slice(start, start + limit),
    page,
    limit,
    totalCount,
    hasMore: start + limit < totalCount,
    totalDeliveryCharges,
    deliveryOrdersCount,
    totalServiceCharges,
    serviceOrdersCount,
    fromCache: true,
  };
}

