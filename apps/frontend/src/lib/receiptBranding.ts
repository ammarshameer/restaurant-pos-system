import type { BusinessSettings } from '../api/settings.api';
import type { ReceiptData } from '../types/receipt.types';
import { getBusinessPhones } from './businessContact';
import { getTenantItem, setTenantItem } from './tenantStorage';

export interface ReceiptBranding {
  name: string;
  address?: string;
  phone?: string;
  secondaryPhone?: string;
  logoUrl?: string | null;
  /** Address from Owner Profile; this is the address printed on receipts. */
  ownerAddress?: string | null;
  /** Mobile numbers from Owner Profile; printed on receipts in order. */
  ownerPhone?: string | null;
  ownerSecondaryPhone?: string | null;
  /** Resolved phone lines: owner numbers first, business phone as fallback. */
  phones: string[];
}

const STORAGE_KEY = 'pos_business_print_settings';

type BrandingSettings = Pick<
  BusinessSettings,
  'id' | 'name' | 'address' | 'phone' | 'logoUrl' | 'ownerAddress' | 'ownerPhone' | 'ownerSecondaryPhone'
>;

/** Keep the previous value only when a payload does not carry that field at all. */
function keepValue<T>(incoming: T | undefined | null, previous: T | null | undefined): T | null {
  if (incoming !== undefined) return incoming ?? null;
  return previous ?? null;
}

/** Prefer an explicit field from the latest receipt payload over the browser cache. */
function firstDefined<T>(...values: Array<T | null | undefined>): T | null {
  for (const value of values) {
    if (value !== undefined) return value;
  }
  return null;
}

export function cacheReceiptBranding(settings: BrandingSettings): void {
  // Business settings and Owner Profile are saved on different pages, so keep
  // whichever value a payload does not carry instead of wiping it from cache.
  const existing = getTenantItem<ReceiptBranding | null>(STORAGE_KEY, null, settings.id);
  const branding: ReceiptBranding = {
    ...existing,
    phones: existing?.phones ?? [],
    name: settings.name,
    address: settings.address,
    phone: settings.phone,
    secondaryPhone: existing?.secondaryPhone ?? null,
    logoUrl: settings.logoUrl,
    ownerAddress: keepValue(settings.ownerAddress, existing?.ownerAddress),
    ownerPhone: keepValue(settings.ownerPhone, existing?.ownerPhone),
    ownerSecondaryPhone: keepValue(settings.ownerSecondaryPhone, existing?.ownerSecondaryPhone),
  };
  setTenantItem(STORAGE_KEY, branding, settings.id);
}

export function getCachedReceiptBranding(): ReceiptBranding | null {
  return getTenantItem<ReceiptBranding | null>(STORAGE_KEY, null);
}

/**
 * Single source of branding for every slip renderer (preview, raster and
 * ESC/POS text). Owner Profile details win because those are what the BO edits;
 * business settings values are only fallbacks. Nullish checks let an
 * intentionally cleared field clear the printed value too.
 */
export function getReceiptBranding(receiptRestaurant?: ReceiptData['restaurant']): ReceiptBranding {
  const cached = getCachedReceiptBranding();
  const ownerAddress = firstDefined(receiptRestaurant?.ownerAddress, cached?.ownerAddress)?.trim() || null;
  const ownerPhone = firstDefined(receiptRestaurant?.ownerPhone, cached?.ownerPhone)?.trim() || null;
  const ownerSecondaryPhone =
    firstDefined(receiptRestaurant?.ownerSecondaryPhone, cached?.ownerSecondaryPhone)?.trim() || null;
  const businessPhone = firstDefined(receiptRestaurant?.phone, cached?.phone)?.trim() || null;
  const businessSecondaryPhone =
    firstDefined(receiptRestaurant?.secondaryPhone, cached?.secondaryPhone)?.trim() || null;
  const phones = getBusinessPhones({
    phone: businessPhone,
    secondaryPhone: businessSecondaryPhone,
    ownerPhone,
    ownerSecondaryPhone,
  });

  return {
    name: receiptRestaurant?.name || cached?.name || 'Restaurant',
    address: ownerAddress || receiptRestaurant?.address || cached?.address || '',
    phone: phones[0] || '',
    secondaryPhone: phones[1] || null,
    phones,
    logoUrl: receiptRestaurant?.logoUrl ?? cached?.logoUrl ?? null,
    ownerAddress,
    ownerPhone,
    ownerSecondaryPhone,
  };
}
