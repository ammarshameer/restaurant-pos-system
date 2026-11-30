import type { BusinessSettings } from '../api/settings.api';
import type { ReceiptData } from '../types/receipt.types';
import { getTenantItem, setTenantItem } from './tenantStorage';

export interface ReceiptBranding {
  name: string;
  address?: string;
  phone?: string;
  logoUrl?: string | null;
  /** Address from Owner Profile; this is the address printed on receipts. */
  ownerAddress?: string | null;
}

const STORAGE_KEY = 'pos_business_print_settings';

type BrandingSettings = Pick<BusinessSettings, 'id' | 'name' | 'address' | 'phone' | 'logoUrl'> & {
  ownerAddress?: string | null;
};

export function cacheReceiptBranding(settings: BrandingSettings): void {
  // Business settings and Owner Profile are saved on different pages, so keep
  // whichever value a payload does not carry instead of wiping it from cache.
  const existing = getTenantItem<ReceiptBranding | null>(STORAGE_KEY, null, settings.id);
  const branding: ReceiptBranding = {
    ...existing,
    name: settings.name,
    address: settings.address,
    phone: settings.phone,
    logoUrl: settings.logoUrl,
    ownerAddress:
      settings.ownerAddress !== undefined
        ? settings.ownerAddress
        : (existing?.ownerAddress ?? null),
  };
  setTenantItem(STORAGE_KEY, branding, settings.id);
}

export function getCachedReceiptBranding(): ReceiptBranding | null {
  return getTenantItem<ReceiptBranding | null>(STORAGE_KEY, null);
}

/**
 * Single source of branding for every slip renderer (preview, raster and
 * ESC/POS text). The owner's address wins because that is what the business
 * owner edits; the business address is only a fallback. Nullish checks (rather
 * than ||) let an intentionally cleared address clear the printed address too.
 */
export function getReceiptBranding(receiptRestaurant?: ReceiptData['restaurant']): ReceiptBranding {
  const cached = getCachedReceiptBranding();
  const ownerAddress = cached?.ownerAddress?.trim();
  return {
    name: receiptRestaurant?.name || cached?.name || 'Restaurant',
    address: ownerAddress || receiptRestaurant?.address || cached?.address || '',
    phone: receiptRestaurant?.phone ?? cached?.phone ?? '',
    logoUrl: receiptRestaurant?.logoUrl ?? cached?.logoUrl ?? null,
    ownerAddress: cached?.ownerAddress ?? null,
  };
}
