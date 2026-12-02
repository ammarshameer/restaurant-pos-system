import { api } from '../lib/api';

export interface BusinessSettings {
  id: string;
  name: string;
  slug: string;
  logoUrl?: string | null;
  address: string;
  phone: string;
  email: string;
  timezone: string;
  businessDayStartHour?: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  themePalette?: string | null;
  themeMode?: string | null;
  /** Address managed in Owner Profile and printed on customer receipts. */
  ownerAddress?: string | null;
  /** Mobile numbers managed in Owner Profile and printed on customer receipts. */
  ownerPhone?: string | null;
  ownerSecondaryPhone?: string | null;
}

export interface BusinessBranding {
  id: string;
  name: string;
  slug: string;
  logoUrl?: string | null;
  address: string;
  phone: string;
  timezone: string;
  businessDayStartHour?: number;
  themePalette?: string | null;
  themeMode?: string | null;
  ownerAddress?: string | null;
  ownerPhone?: string | null;
  ownerSecondaryPhone?: string | null;
}

export const settingsApi = {
  getBranding: async () => {
    return api.get<BusinessBranding>('/settings/branding');
  },

  getBusinessSettings: async (): Promise<BusinessSettings> => {
    return api.get('/settings/business');
  },

  updateBusinessSettings: async (data: Partial<BusinessSettings>): Promise<BusinessSettings> => {
    return api.patch('/settings/business', data);
  },
};
