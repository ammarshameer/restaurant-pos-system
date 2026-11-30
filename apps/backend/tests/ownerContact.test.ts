import { test } from 'node:test';
import assert from 'node:assert/strict';

import { getOwnerContactDetails } from '../src/utils/ownerContact';

test('getOwnerContactDetails returns both owner mobile numbers for slips', async () => {
  let query: any;
  const prisma = {
    employee: {
      findFirst: async (args: any) => {
        query = args;
        return {
          address: '  Shop 12, Main Street  ',
          phone: '  0300 1234567  ',
          secondaryPhone: '  0301 7654321  ',
        };
      },
    },
  } as any;

  const details = await getOwnerContactDetails(prisma, 'restaurant-1');

  assert.deepEqual(details, {
    ownerAddress: 'Shop 12, Main Street',
    ownerPhone: '0300 1234567',
    ownerSecondaryPhone: '0301 7654321',
  });
  assert.equal(query.where.restaurantId, 'restaurant-1');
  assert.equal(query.select.secondaryPhone, true);
});

test('getOwnerContactDetails maps blank owner numbers to null', async () => {
  const prisma = {
    employee: {
      findFirst: async () => ({ address: '', phone: '  ', secondaryPhone: null }),
    },
  } as any;

  const details = await getOwnerContactDetails(prisma, 'restaurant-1');

  assert.deepEqual(details, {
    ownerAddress: null,
    ownerPhone: null,
    ownerSecondaryPhone: null,
  });
});
