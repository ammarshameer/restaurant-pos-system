import { test } from 'node:test';
import assert from 'node:assert/strict';

import { OrderService } from '../src/services/order.service';

/**
 * Offline sync retries must never duplicate an invoice. These tests drive
 * OrderService.createOrder through a caller-supplied fake transaction client
 * (the same injection path web-order acceptance uses) and prove that two
 * submissions carrying the same idempotency key create exactly one order.
 */
function makeFakeDb() {
  const orders: any[] = [];
  const menuItem = {
    id: 'item-1',
    name: 'Chicken Tea',
    price: 100,
    ingredients: [],
    inventoryItems: [],
  };

  const db: any = {
    restaurant: {
      findUnique: async ({ where }: any) =>
        where.id === 'restaurant-1' ? { id: 'restaurant-1', name: 'Testaurant' } : null,
    },
    employee: {
      findFirst: async () => ({ id: 'employee-1', isActive: true }),
    },
    menuItem: {
      findFirst: async () => menuItem,
    },
    deal: {
      findFirst: async () => null,
    },
    customer: {
      findFirst: async () => null,
    },
    order: {
      findFirst: async ({ where, orderBy }: any) => {
        if (Array.isArray(where?.OR)) {
          return (
            orders.find(
              (order) =>
                order.restaurantId === where.restaurantId &&
                where.OR.some(
                  (clause: any) =>
                    (clause.clientId && order.clientId === clause.clientId) ||
                    (clause.id && order.id === clause.id)
                )
            ) || null
          );
        }
        if (where?.orderNumber !== undefined) {
          return orders.find((order) => order.orderNumber === where.orderNumber) || null;
        }
        if (orderBy?.orderNumber === 'desc') {
          return orders.length
            ? { orderNumber: Math.max(...orders.map((order) => order.orderNumber)) }
            : null;
        }
        return null;
      },
      create: async ({ data }: any) => {
        const created = {
          id: data.id || `order-${orders.length + 1}`,
          ...data,
          items: data.items?.create || [],
          payments: [],
        };
        orders.push(created);
        return created;
      },
    },
  };

  return { db, orders };
}

const baseOrder = {
  restaurantId: 'restaurant-1',
  serverId: 'employee-1',
  orderType: 'TAKE_AWAY',
  items: [{ menuItemId: 'item-1', name: 'Chicken Tea', quantity: 2 }],
};

test('submitting the same clientRef twice creates exactly one order', async () => {
  const { db, orders } = makeFakeDb();
  const service = new OrderService();

  const first = await service.createOrder(
    { ...baseOrder, clientRef: 'offline-uuid-1' },
    db,
    false
  );
  const second = await service.createOrder(
    { ...baseOrder, clientRef: 'offline-uuid-1' },
    db,
    false
  );

  assert.equal(orders.length, 1);
  assert.equal(second.id, first.id);
  assert.equal(second.orderNumber, first.orderNumber);
  assert.equal(first.clientId, 'offline-uuid-1');
});

test('submitting the same clientId twice creates exactly one order', async () => {
  const { db, orders } = makeFakeDb();
  const service = new OrderService();

  const first = await service.createOrder(
    { ...baseOrder, id: 'offline-uuid-2', clientId: 'offline-uuid-2' },
    db,
    false
  );
  const second = await service.createOrder(
    { ...baseOrder, id: 'offline-uuid-2', clientId: 'offline-uuid-2' },
    db,
    false
  );

  assert.equal(orders.length, 1);
  assert.equal(second.id, first.id);
});

test('different idempotency keys still create separate orders', async () => {
  const { db, orders } = makeFakeDb();
  const service = new OrderService();

  await service.createOrder({ ...baseOrder, clientRef: 'offline-uuid-a' }, db, false);
  await service.createOrder({ ...baseOrder, clientRef: 'offline-uuid-b' }, db, false);

  assert.equal(orders.length, 2);
  assert.notEqual(orders[0].orderNumber, orders[1].orderNumber);
});
