import { test } from 'node:test';
import assert from 'node:assert/strict';

import { getBusinessPhones, uniquePhones } from '../../frontend/src/lib/businessContact';

test('uniquePhones keeps order, trims blanks and removes formatting-only duplicates', () => {
  assert.deepEqual(
    uniquePhones(' 0300 1234567 ', '', null, '0300-1234567', ' 0301 7654321 '),
    ['0300 1234567', '0301 7654321']
  );
});

test('getBusinessPhones prefers both owner profile numbers over business settings', () => {
  assert.deepEqual(
    getBusinessPhones({
      phone: '042 1111111',
      secondaryPhone: '042 2222222',
      ownerPhone: '0300 1234567',
      ownerSecondaryPhone: '0301 7654321',
    }),
    ['0300 1234567', '0301 7654321']
  );
});

test('getBusinessPhones falls back to business settings when owner numbers are empty', () => {
  assert.deepEqual(
    getBusinessPhones({
      phone: '042 1111111',
      secondaryPhone: '042 2222222',
      ownerPhone: '',
      ownerSecondaryPhone: null,
    }),
    ['042 1111111', '042 2222222']
  );
});
