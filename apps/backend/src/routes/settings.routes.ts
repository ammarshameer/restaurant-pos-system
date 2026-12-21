import { Router, Response, NextFunction } from 'express';
import { PrismaClient } from '@prisma/client';
import {
  AuthRequest,
  getAuthenticatedRestaurantId,
  requirePermission,
} from '../middleware/auth';
import { slugify } from '../permissions';
import { getOwnerContactDetails } from '../utils/ownerContact';
import { validateLogo } from '../utils/validateLogo';
import { persistImageForStorage, deleteStoredMedia } from '../services/storage.service';

const router = Router();
const prisma = new PrismaClient();

export const PALETTES = [
  'espresso',
  'wine',
  'ocean',
  'emerald',
  'royal',
  'sunset',
  'rose',
  'midnight',
] as const;

router.get('/branding', async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const restaurantId = getAuthenticatedRestaurantId(req);
    const restaurant = await prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: {
        id: true,
        name: true,
        slug: true,
        logoUrl: true,
        address: true,
        phone: true,
        timezone: true,
        businessDayStartHour: true,
        themePalette: true,
        themeMode: true,
      },
    });
    if (!restaurant) return res.status(404).json({ error: 'Restaurant not found' });
    res.json({ ...restaurant, ...(await getOwnerContactDetails(prisma, restaurantId)) });
  } catch (error) {
    next(error);
  }
});

// Get current tenant business profile
router.get('/business', requirePermission('settings.manage'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const restaurantId = getAuthenticatedRestaurantId(req);
    const restaurant = await prisma.restaurant.findUnique({
      where: { id: restaurantId },
      select: {
        id: true,
        name: true,
        slug: true,
        logoUrl: true,
        address: true,
        phone: true,
        email: true,
        timezone: true,
        businessDayStartHour: true,
        themePalette: true,
        themeMode: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (!restaurant) {
      return res.status(404).json({ error: 'Restaurant profile not found' });
    }

    res.json({ ...restaurant, ...(await getOwnerContactDetails(prisma, restaurantId)) });
  } catch (error) {
    next(error);
  }
});

// Update current tenant business profile
router.patch('/business', requirePermission('settings.manage'), async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const restaurantId = getAuthenticatedRestaurantId(req);
    const { name, address, phone, email, timezone, businessDayStartHour, logoUrl, slug, themePalette, themeMode } = req.body;

    const updateData: any = {};

    if (name !== undefined && name.trim()) updateData.name = name.trim();
    if (address !== undefined) updateData.address = address.trim();
    if (phone !== undefined) updateData.phone = phone.trim();
    if (email !== undefined) updateData.email = email.trim();
    if (timezone !== undefined && timezone.trim()) updateData.timezone = timezone.trim();
    if (businessDayStartHour !== undefined) {
      const hr = Number(businessDayStartHour);
      if (!Number.isInteger(hr) || hr < 0 || hr > 23) {
        return res.status(400).json({ error: 'Business day start hour must be an integer between 0 and 23' });
      }
      updateData.businessDayStartHour = hr;
    }

    if (themePalette !== undefined) {
      if (!PALETTES.includes(themePalette)) {
        return res.status(400).json({ error: `Invalid palette: ${themePalette}. Must be one of: ${PALETTES.join(', ')}` });
      }
      updateData.themePalette = themePalette;
    }

    if (themeMode !== undefined) {
      if (!['dark', 'light'].includes(themeMode)) {
        return res.status(400).json({ error: `Invalid themeMode: ${themeMode}. Must be 'dark' or 'light'` });
      }
      updateData.themeMode = themeMode;
    }

    let previousLogoUrl: string | null = null;
    if (logoUrl !== undefined) {
      const current = await prisma.restaurant.findUnique({
        where: { id: restaurantId },
        select: { logoUrl: true },
      });
      previousLogoUrl = current?.logoUrl ?? null;
      if (logoUrl === null || logoUrl === '') {
        updateData.logoUrl = null;
      } else {
        const validation = validateLogo(logoUrl);
        if (!validation.valid) {
          return res.status(400).json({ error: validation.error });
        }
        updateData.logoUrl = await persistImageForStorage(logoUrl, restaurantId, 'branding');
      }
      if (previousLogoUrl && previousLogoUrl !== updateData.logoUrl) {
        void deleteStoredMedia(previousLogoUrl);
      }
    }

    if (slug !== undefined && slug.trim()) {
      const candidate = slugify(slug);
      const existing = await prisma.restaurant.findFirst({
        where: { slug: candidate, id: { not: restaurantId } },
      });
      if (existing) {
        return res.status(400).json({ error: 'This business code/slug is already in use by another restaurant' });
      }
      updateData.slug = candidate;
    }

    const updated = await prisma.restaurant.update({
      where: { id: restaurantId },
      data: updateData,
      select: {
        id: true,
        name: true,
        slug: true,
        logoUrl: true,
        address: true,
        phone: true,
        email: true,
        timezone: true,
        businessDayStartHour: true,
        themePalette: true,
        themeMode: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    res.json({ ...updated, ...(await getOwnerContactDetails(prisma, restaurantId)) });
  } catch (error) {
    next(error);
  }
});

export default router;
