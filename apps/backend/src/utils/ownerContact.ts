import type { PrismaClient } from '@prisma/client';

export interface OwnerContactDetails {
  ownerAddress: string | null;
  ownerPhone: string | null;
  ownerSecondaryPhone: string | null;
}

/**
 * Contact details maintained by the business owner in Owner Profile.
 *
 * Slips, payslips and business API responses use these values first; the
 * restaurant/business settings values are only fallbacks.
 */
export async function getOwnerContactDetails(
  prisma: PrismaClient,
  restaurantId: string
): Promise<OwnerContactDetails> {
  const owner = await prisma.employee.findFirst({
    where: {
      restaurantId,
      isActive: true,
      OR: [{ role: 'OWNER' }, { roleRecord: { isOwnerRole: true } }],
    },
    select: { address: true, phone: true, secondaryPhone: true },
    orderBy: { createdAt: 'asc' },
  });

  return {
    ownerAddress: owner?.address?.trim() || null,
    ownerPhone: owner?.phone?.trim() || null,
    ownerSecondaryPhone: owner?.secondaryPhone?.trim() || null,
  };
}
