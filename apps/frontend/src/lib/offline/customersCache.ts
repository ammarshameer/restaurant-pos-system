import { customerApi, type Customer, type CustomerList } from '../../api/customer.api';
import { getCustomersCache, saveCustomersCache, type CachedCustomersRecord } from './db';

const PAGE_SIZE = 100;

/**
 * Download the restaurant's full customer list through the existing
 * paginated API and snapshot it into IndexedDB, so the POS customer
 * picker keeps working offline.
 *
 * customerApi throws on network errors (unlike menuApi, which swallows
 * them), and an empty result is never allowed to overwrite a good cache
 * either way: a failed refresh keeps the previous snapshot instead of
 * leaving the picker with no customers at all.
 */
export async function refreshCustomersCache(
  restaurantId: string
): Promise<CachedCustomersRecord | undefined> {
  const customers: Customer[] = [];
  try {
    let page = 1;
    // Hard stop well beyond any realistic customer count, so a
    // misbehaving hasMore flag can never loop forever.
    while (page <= 200) {
      const res = await customerApi.list({ page, limit: PAGE_SIZE });
      customers.push(...res.data);
      if (!res.hasMore) break;
      page += 1;
    }
  } catch {
    return getCustomersCache(restaurantId);
  }

  if (customers.length === 0) {
    return getCustomersCache(restaurantId);
  }

  const record: CachedCustomersRecord = {
    restaurantId,
    customers,
    cachedAt: new Date().toISOString(),
  };
  await saveCustomersCache(record);
  return record;
}

/**
 * Serve one page of customers from the IndexedDB snapshot, in the same
 * shape customerApi.list returns, with the search applied locally
 * (name substring, phone substring, or phone-digits substring — matching
 * how the picker searches by name or mobile number).
 */
export async function getCachedCustomersPage(
  restaurantId: string,
  params?: { page?: number; limit?: number; search?: string }
): Promise<CustomerList> {
  const page = Math.max(1, params?.page || 1);
  const limit = Math.max(1, params?.limit || 20);
  const cache = await getCustomersCache(restaurantId);
  if (!cache) {
    return { data: [], page, limit, totalCount: 0, hasMore: false };
  }

  let customers = cache.customers;
  if (params?.search?.trim()) {
    const q = params.search.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    customers = customers.filter(
      (customer) =>
        customer.name.toLowerCase().includes(q) ||
        (customer.phone || '').toLowerCase().includes(q) ||
        (qDigits.length >= 3 &&
          (customer.phone || '').replace(/\D/g, '').includes(qDigits))
    );
  }

  const totalCount = customers.length;
  const start = (page - 1) * limit;
  return {
    data: customers.slice(start, start + limit),
    page,
    limit,
    totalCount,
    hasMore: start + limit < totalCount,
  };
}
