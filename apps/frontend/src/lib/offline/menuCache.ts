import { menuApi } from '../../api/menu.api';
import type { MenuItem } from '../../store/slices/menuSlice';
import type { PaginatedResponse } from '../../types/pagination';
import { getMenuCache, saveMenuCache, type CachedMenuRecord } from './db';

const PAGE_SIZE = 100;

/**
 * Download the restaurant's full menu through the existing paginated API and
 * snapshot it into IndexedDB for offline POS use.
 *
 * menuApi swallows network errors and returns an empty page, so an empty
 * result is never allowed to overwrite a good cache: a failed refresh keeps
 * the previous snapshot instead of leaving the POS with no menu at all.
 */
export async function refreshMenuCache(restaurantId: string): Promise<CachedMenuRecord | undefined> {
  const items: MenuItem[] = [];
  let page = 1;
  // Hard stop well beyond any realistic menu size, so a misbehaving
  // hasMore flag can never loop forever.
  while (page <= 200) {
    const res = await menuApi.getMenuItemsPaginated({ page, limit: PAGE_SIZE, restaurantId, lite: true });
    items.push(...res.data);
    if (!res.hasMore) break;
    page += 1;
  }

  if (items.length === 0) {
    return getMenuCache(restaurantId);
  }

  const record: CachedMenuRecord = {
    restaurantId,
    items,
    categories: ['All', ...Array.from(new Set(items.map((item) => item.category)))],
    cachedAt: new Date().toISOString(),
  };
  await saveMenuCache(record);
  return record;
}

/** Serve one page of the POS menu from the IndexedDB snapshot. */
export async function getCachedMenuPage(
  restaurantId: string,
  params?: { page?: number; limit?: number; search?: string; category?: string }
): Promise<PaginatedResponse<MenuItem>> {
  const page = Math.max(1, params?.page || 1);
  const limit = Math.max(1, params?.limit || 50);
  const cache = await getMenuCache(restaurantId);
  if (!cache) {
    return { data: [], page, limit, totalCount: 0, hasMore: false };
  }

  let items = cache.items;
  if (params?.category && params.category !== 'All') {
    items = items.filter((item) => item.category === params.category);
  }
  if (params?.search?.trim()) {
    const q = params.search.trim().toLowerCase();
    items = items.filter(
      (item) =>
        item.name.toLowerCase().includes(q) || (item.description || '').toLowerCase().includes(q)
    );
  }

  const totalCount = items.length;
  const start = (page - 1) * limit;
  return {
    data: items.slice(start, start + limit),
    page,
    limit,
    totalCount,
    hasMore: start + limit < totalCount,
  };
}
