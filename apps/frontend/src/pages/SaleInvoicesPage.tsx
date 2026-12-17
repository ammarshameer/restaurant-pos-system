import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { RootState } from '../store/store';
import { Order, OrderItem, updateOrder, removeOrder, addOrder, updatePaymentStatus } from '../store/slices/orderSlice';
import { MenuItem } from '../store/slices/menuSlice';
import { ReceiptModal, ReceiptData } from '../components/ReceiptModal';
import { orderApi } from '../api/order.api';
import { paymentApi } from '../api/payment.api';
import { settingsApi } from '../api/settings.api';
import { dealApi } from '../api/deal.api';
import { InfiniteScrollSentinel } from '../components/InfiniteScrollSentinel';
import { formatPKR } from '../utils/format';
import { socketClient } from '../lib/socket';
import { usePermission } from '../lib/permissions';
import { getAccessToken, getCurrentRestaurantId } from '../lib/session';
import { listOutbox, getOutboxEntry, removeOutbox, updateOutbox, recoverStaleSyncingEntry, getOutboxStats, type OutboxStats } from '../lib/offline/db';
import {
  getCachedInvoicesPage,
  mergeIntoInvoicesCache,
  refreshInvoicesCache,
  upsertCachedInvoice,
} from '../lib/offline/invoicesCache';
import { flushOfflineOutbox } from '../lib/offline/sync';
import { useOnlineStatus } from '../lib/connectivity';
import { getBusinessDayRange, formatBusinessHourLabel } from '../utils/businessDay';
import { Input, Select } from '../components/ui';

type InvoiceDateRange = 'all' | 'today' | 'yesterday' | 'week' | 'month' | 'custom';

/** A server invoice, or a locally queued offline sale awaiting sync. */
type InvoiceRow = Order & {
  pendingSync?: boolean;
  tempNumber?: string;
  /** Dexie outbox key for pending rows; edit/delete branch on it. */
  clientRef?: string;
  /** Outbox status at last read ('PENDING' | 'SYNCING'), for display only —
   *  edit/delete re-read the entry fresh before acting. */
  outboxStatus?: string;
};

function toInputDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`;
}

function getPaidAmount(order: Order): number {
  return Math.max(0, Number(order.totalPaid || 0));
}

function getDueAmount(order: Order): number {
  const total = Number(order.total || 0);
  const paid = getPaidAmount(order);
  const stored = Number(order.amountDue ?? 0);

  // Udhaar/credit orders can show zero cash remaining even when cash paid is
  // below the total, because the balance was moved to the customer ledger.
  if (order.settledToCredit) return Math.max(0, stored);
  if (stored > 0.01) return stored;
  return Math.max(0, +(total - paid).toFixed(2));
}

export const SaleInvoicesPage: React.FC = () => {
  const dispatch = useDispatch();
  const queryClient = useQueryClient();
  const menuItems = useSelector((state: RootState) => state.menu.items);
  const authUser = useSelector((state: RootState) => state.auth.user);
  const { data: branding } = useQuery({
    queryKey: ['business-branding'],
    queryFn: () => settingsApi.getBranding(),
    staleTime: 30_000,
  });
  const { data: activeDeals = [] } = useQuery({
    queryKey: ['deals', 'active'],
    queryFn: () => dealApi.getActiveDeals(),
    staleTime: 60_000,
  });
  const businessDayStartHour = branding?.businessDayStartHour ?? authUser?.businessDayStartHour ?? 0;
  const canViewDeliveryCharges = Boolean(authUser?.features?.includes('delivery_charges'));
  const canViewServiceCharges = Boolean(authUser?.features?.includes('service_charges'));
  const canUpdateOrders = usePermission('orders.update');
  const canCancelOrders = usePermission('orders.cancel');
  const canApplyDiscount = usePermission('orders.discount');

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedOrderType, setSelectedOrderType] = useState<'ALL' | 'DINE_IN' | 'TAKE_AWAY' | 'DELIVERY'>('ALL');
  const [selectedPaymentStatus, setSelectedPaymentStatus] = useState<'ALL' | 'PAID' | 'PARTIAL' | 'UDHAAR' | 'UNPAID'>('ALL');
  const [dateRange, setDateRange] = useState<InvoiceDateRange>('all');
  const [selectedDate, setSelectedDate] = useState<string>(() => toInputDate(new Date()));
  const PAGE_SIZE = 50;

  const dateRangeBounds = useMemo(
    () => getBusinessDayRange(dateRange, selectedDate, businessDayStartHour),
    [dateRange, selectedDate, businessDayStartHour]
  );

  // Receipt Modal State
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [receiptData, setReceiptData] = useState<ReceiptData | null>(null);

  // Edit Invoice Modal State
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editingOrder, setEditingOrder] = useState<Order | null>(null);

  // Edit form state
  const [editOrderType, setEditOrderType] = useState<'DINE_IN' | 'TAKE_AWAY' | 'DELIVERY'>('DINE_IN');
  const [editCustomerName, setEditCustomerName] = useState('');
  const [editCustomerPhone, setEditCustomerPhone] = useState('');
  const [editDeliveryAddress, setEditDeliveryAddress] = useState('');
  const [editDineInTag, setEditDineInTag] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editPaymentStatus, setEditPaymentStatus] = useState<'PAID' | 'PARTIAL' | 'UNPAID'>('PAID');
  const [editPaymentMethod, setEditPaymentMethod] = useState('CASH');
  const [editTaxRate, setEditTaxRate] = useState<number>(0);
  const [editServiceChargeAmount, setEditServiceChargeAmount] = useState<number>(0);
  const [editDeliveryChargeAmount, setEditDeliveryChargeAmount] = useState<number>(0);
  const [editDiscountPercent, setEditDiscountPercent] = useState<number>(0);
  const [editItems, setEditItems] = useState<OrderItem[]>([]);
  const [selectedMenuItemToAdd, setSelectedMenuItemToAdd] = useState<string>('');
  const [payingRemaining, setPayingRemaining] = useState(false);
  const [paymentClientId, setPaymentClientId] = useState('');

  // Toast alert
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const online = useOnlineStatus();

  // Infinite Query: lazily loads 50 invoices per batch as the list scrolls.
  const {
    data,
    isLoading,
    isFetching,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: ['orders', selectedOrderType, selectedPaymentStatus, searchQuery, dateRange, selectedDate, businessDayStartHour, online],
    queryFn: async ({ pageParam = 1 }) => {
      const restaurantId = getCurrentRestaurantId();
      const readCached = () =>
        restaurantId
          ? getCachedInvoicesPage(restaurantId, {
              page: pageParam,
              limit: PAGE_SIZE,
              orderType: selectedOrderType !== 'ALL' ? selectedOrderType : undefined,
              paymentStatus: selectedPaymentStatus !== 'ALL' ? selectedPaymentStatus : undefined,
              search: searchQuery.trim() || undefined,
              startDate: dateRangeBounds?.start,
              endDate: dateRangeBounds?.end,
            })
          : Promise.resolve({
              data: [] as Order[],
              page: pageParam,
              limit: PAGE_SIZE,
              totalCount: 0,
              hasMore: false,
              totalDeliveryCharges: 0,
              deliveryOrdersCount: 0,
              totalServiceCharges: 0,
              serviceOrdersCount: 0,
            });

      if (!navigator.onLine) {
        return readCached();
      }

      const res = await orderApi.getOrdersPaginated({
        page: pageParam,
        limit: PAGE_SIZE,
        orderType: selectedOrderType !== 'ALL' ? selectedOrderType : undefined,
        paymentStatus: selectedPaymentStatus !== 'ALL' ? selectedPaymentStatus : undefined,
        search: searchQuery.trim() || undefined,
        startDate: dateRangeBounds?.start.toISOString(),
        endDate: dateRangeBounds?.end.toISOString(),
      });

      if (res.offlineError) {
        return readCached();
      }

      if (restaurantId && res.data.length > 0) {
        void mergeIntoInvoicesCache(restaurantId, res.data).catch(() => undefined);
      }
      return res;
    },
    initialPageParam: 1,
    getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.page + 1 : undefined),
    // getOrdersPaginated resolves an empty page on network failure, so let
    // this query run offline too: it settles (empty server list) instead of
    // hanging in React Query's paused state, while the Pending-sync merge
    // below renders local invoices regardless.
    networkMode: 'always',
  });

  const serverOrders = useMemo(() => data?.pages.flatMap((page) => page.data) || [], [data]);
  const serverTotalCount = data?.pages[0]?.totalCount ?? 0;

  // ---- Offline sales awaiting sync (merged into the list) -----------------
  const [pendingInvoices, setPendingInvoices] = useState<InvoiceRow[]>([]);
  const [outboxStats, setOutboxStats] = useState<OutboxStats>({ total: 0, pending: 0, syncing: 0, failed: 0 });
  const [syncingNow, setSyncingNow] = useState(false);
  const [lastSyncError, setLastSyncError] = useState<string | null>(null);

  // Shared by the mount/interval/sync-event refresh below and by the
  // pending-row edit/delete handlers, so every path re-reads the outbox the
  // same way.
  const loadPendingInvoices = useCallback(async () => {
    const restaurantId = getCurrentRestaurantId();
    if (!restaurantId) return;
    const entries = await listOutbox(restaurantId).catch((err) => {
      // Never fail silently: an unreadable outbox previously rendered as
      // "no pending invoices", making real offline sales invisible.
      console.warn('Failed to read the offline outbox:', err);
      return [] as Awaited<ReturnType<typeof listOutbox>>;
    });
    const stats = await getOutboxStats(restaurantId).catch(() => ({ total: 0, pending: 0, syncing: 0, failed: 0 }));
    setOutboxStats(stats);
    // Map defensively per entry: one malformed/legacy row is skipped with
    // a warning instead of blanking every other queued invoice.
    const rows: InvoiceRow[] = [];
    for (const entry of entries) {
      try {
        const p: any = entry.payload || {};
        const paid = entry.payment ? entry.payment.amount : Number(p.totalPaid || 0);
        rows.push({
          ...p,
          // The table maps over items unconditionally; a queued payload
          // without an items array must not crash the whole page.
          items: Array.isArray(p.items) ? p.items : [],
          id: p.id || entry.clientRef,
          orderNumber: entry.tempNumber,
          tempNumber: entry.tempNumber,
          clientRef: entry.clientRef,
          outboxStatus: entry.status,
          pendingSync: true,
          paymentStatus: entry.payment ? 'PAID' : p.paymentStatus || 'UNPAID',
          totalPaid: paid,
          amountDue: entry.payment
            ? Math.max(0, Number(p.total || 0) - paid)
            : p.amountDue,
          createdAt: entry.createdAt,
          notes: [p.notes, entry.lastError ? `Sync error: ${entry.lastError} (attempt ${entry.attempts})` : '']
            .filter(Boolean)
            .join(' • '),
        } as InvoiceRow);
      } catch (err) {
        console.warn('Skipping malformed offline outbox entry:', entry?.clientRef, err);
      }
    }
    setPendingInvoices(rows.reverse());
  }, []);

  useEffect(() => {
    void loadPendingInvoices();
    const onSynced = () => {
      setLastSyncError(null);
      void loadPendingInvoices();
      // A synced invoice leaves the outbox and becomes a server invoice.
      // Refetch the server list too, otherwise this page keeps showing the
      // pre-sync query result (60s staleTime, no focus refetch) and the
      // invoice appears to vanish the moment its Pending row is removed.
      void queryClient.invalidateQueries({ queryKey: ['orders'] });
    };
    const onSyncError = (e: any) => {
      const msg = e?.detail?.failed || 'Some offline invoices could not sync.';
      setLastSyncError(String(msg));
      void loadPendingInvoices();
    };
    window.addEventListener('offline-outbox-synced', onSynced);
    window.addEventListener('offline-outbox-sync-error', onSyncError as any);
    window.addEventListener('online', onSynced);
    const timer = window.setInterval(() => void loadPendingInvoices(), 30_000);
    return () => {
      window.removeEventListener('offline-outbox-synced', onSynced);
      window.removeEventListener('offline-outbox-sync-error', onSyncError as any);
      window.removeEventListener('online', onSynced);
      window.clearInterval(timer);
    };
  }, [queryClient, loadPendingInvoices]);

  const orders = useMemo<InvoiceRow[]>(() => {
    const serverIds = new Set(serverOrders.map((order) => order.id));
    const search = searchQuery.trim().toLowerCase();
    const pending = pendingInvoices.filter((row) => {
      if (serverIds.has(row.id)) return false;
      if (selectedOrderType !== 'ALL' && row.orderType !== selectedOrderType) return false;
      if (selectedPaymentStatus !== 'ALL') {
        if (selectedPaymentStatus === 'UDHAAR') return false;
        if (row.paymentStatus !== selectedPaymentStatus) return false;
      }
      if (dateRangeBounds) {
        const created = new Date(row.createdAt).getTime();
        if (created < dateRangeBounds.start.getTime() || created > dateRangeBounds.end.getTime()) {
          return false;
        }
      }
      if (search) {
        const haystack = [
          row.tempNumber,
          row.customerName,
          row.customerPhone,
          row.deliveryAddress,
          row.dineInTag,
          row.notes,
          ...(row.items || []).flatMap((item: any) => [item.name, item.menuItem?.name, item.deal?.name]),
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(search)) return false;
      }
      return true;
    });
    return [...pending, ...serverOrders];
  }, [pendingInvoices, serverOrders, selectedOrderType, selectedPaymentStatus, searchQuery, dateRangeBounds]);

  const totalCount = serverTotalCount + pendingInvoices.length;

  // Keep today's invoice snapshot warm while online so offline Sale Invoices
  // continues showing today's server invoices alongside offline-queued ones.
  useEffect(() => {
    const restaurantId = getCurrentRestaurantId();
    if (!restaurantId || !navigator.onLine) return;
    void refreshInvoicesCache(restaurantId, businessDayStartHour).catch(() => undefined);
  }, [online, businessDayStartHour]);

  // Real-time WebSocket updates: refresh/update active page cache
  useEffect(() => {
    const token = getAccessToken() || 'pos-token';
    const socket = socketClient.connect(token);
    if (!socket) return;

    const handleNewOrder = (incoming: any) => {
      queryClient.setQueriesData({ queryKey: ['orders'] }, (oldData: any) => {
        if (!oldData || !Array.isArray(oldData.pages) || oldData.pages.length === 0) return oldData;
        if (oldData.pages.some((page: any) => page.data.some((o: any) => o.id === incoming.id))) {
          return oldData;
        }
        const firstPage = oldData.pages[0];
        return {
          ...oldData,
          pages: [
            {
              ...firstPage,
              data: [incoming, ...firstPage.data].slice(0, PAGE_SIZE),
              totalCount: (firstPage.totalCount || 0) + 1,
            },
            ...oldData.pages.slice(1),
          ],
        };
      });
      dispatch(addOrder(incoming));
      const rid = getCurrentRestaurantId();
      if (rid && incoming?.id) void upsertCachedInvoice(rid, incoming).catch(() => undefined);
    };

    const handleUpdatedOrder = (incoming: any) => {
      queryClient.setQueriesData({ queryKey: ['orders'] }, (oldData: any) => {
        if (!oldData || !Array.isArray(oldData.pages)) return oldData;
        return {
          ...oldData,
          pages: oldData.pages.map((page: any) => ({
            ...page,
            data: page.data.map((o: any) => (o.id === incoming.id ? { ...o, ...incoming } : o)),
          })),
        };
      });
      dispatch(updateOrder(incoming));
      const rid = getCurrentRestaurantId();
      if (rid && incoming?.id) void upsertCachedInvoice(rid, incoming).catch(() => undefined);
    };

    socket.on('order:new', handleNewOrder);
    socket.on('order:updated', handleUpdatedOrder);

    return () => {
      socket.off('order:new', handleNewOrder);
      socket.off('order:updated', handleUpdatedOrder);
    };
  }, [queryClient, dispatch]);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 4000);
  };

  // KPI calculations
  const totalInvoiced = orders.reduce((sum, o) => sum + (o.total || 0), 0);
  const paidOrders = orders.filter((o) => o.paymentStatus === 'PAID' && !o.settledToCredit);
  const udhaarOrders = orders.filter((o) => Boolean(o.settledToCredit));
  const partialOrders = orders.filter((o) => o.paymentStatus === 'PARTIAL' && !o.settledToCredit);
  const unpaidOrders = orders.filter((o) => o.paymentStatus === 'UNPAID' && !o.settledToCredit);

  const paidRevenue = orders.reduce((sum, o) => sum + getPaidAmount(o), 0);
  const udhaarAmount = udhaarOrders.reduce(
    (sum, o) => sum + (o.amountDue !== undefined ? o.amountDue : Math.max(0, o.total - (o.totalPaid || 0))),
    0
  );
  const unpaidRevenue = orders
    .filter((o) => !o.settledToCredit)
    .reduce((sum, o) => sum + getDueAmount(o), 0);

  const fallbackDeliveryCharges = orders.reduce((sum, o) => sum + Number(o.deliveryCharge || 0), 0);
  const fallbackDeliveryOrdersCount = orders.filter((o) => Number(o.deliveryCharge || 0) > 0).length;
  const totalDeliveryCharges = data?.pages[0]?.totalDeliveryCharges ?? fallbackDeliveryCharges;
  const deliveryOrdersCount = data?.pages[0]?.deliveryOrdersCount ?? fallbackDeliveryOrdersCount;

  const fallbackServiceCharges = orders.reduce((sum, o) => sum + Number(o.serviceCharge || 0), 0);
  const fallbackServiceOrdersCount = orders.filter((o) => Number(o.serviceCharge || 0) > 0).length;
  const totalServiceCharges = data?.pages[0]?.totalServiceCharges ?? fallbackServiceCharges;
  const serviceOrdersCount = data?.pages[0]?.serviceOrdersCount ?? fallbackServiceOrdersCount;

  const handleOpenReceipt = (order: Order) => {
    const isDineIn = order.orderType === 'DINE_IN';
    const isDelivery = order.orderType === 'DELIVERY';

    const receipt: ReceiptData = {
      orderNumber: order.orderNumber,
      orderId: order.id,
      date: order.createdAt,
      orderType: order.orderTypeLabel || (order.orderType === 'TAKE_AWAY' ? 'Take Away' : order.orderType === 'DELIVERY' ? 'Delivery' : 'Dine In'),
      server: typeof order.server === 'object' && order.server ? `${order.server.firstName} ${order.server.lastName}` : 'Cashier',
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      notes: [
        order.notes ? `Note: ${order.notes}` : '',
        order.deliveryAddress ? `Delivery: ${order.deliveryAddress}` : '',
        order.dineInTag ? `Seat/Tag: ${order.dineInTag}` : '',
      ]
        .filter(Boolean)
        .join(' • '),
      items: order.items.map((i: any) => {
        const comps = i.deal?.dealItems
          ? i.deal.dealItems.map((di: any) => `${di.quantity}x ${di.menuItem?.name || 'Item'}`)
          : i.dealComponents;
        return {
          name: i.deal?.name ? `🎁 ${i.deal.name}` : (i.name || i.menuItem?.name || 'Item'),
          quantity: i.quantity,
          unitPrice: i.unitPrice || i.price,
          total: (i.unitPrice || i.price) * i.quantity,
          notes: i.notes,
          isDeal: Boolean(i.dealId || i.isDeal),
          dealComponents: comps,
        };
      }),
      subtotal: order.subtotal,
      serviceCharge: isDineIn ? order.serviceCharge : 0,
      deliveryCharge: isDelivery ? order.deliveryCharge : 0,
      tax: isDineIn ? order.tax : 0,
      taxRate: isDineIn ? order.taxRate : 0,
      discountPercent: order.discountPercent || 0,
      discountAmount: order.discountAmount || 0,
      total: order.total,
      totalPaid: getPaidAmount(order),
      amountDue: getDueAmount(order),
      settledToCredit: Boolean(order.settledToCredit),
      change: order.change || 0,
      paymentMethod: order.paymentMethod || (order.settledToCredit ? 'UDHAAR / CREDIT' : 'CASH'),
    };

    setReceiptData(receipt);
    setReceiptOpen(true);
  };

  /**
   * Fresh-read race guard for pending-row actions. The sync engine flips an
   * entry to SYNCING while it replays it; editing or deleting at that moment
   * could race the flush (a delete could be overwritten by the replay, an
   * edit silently lost when the entry is removed). Returns the entry when
   * the action may proceed, or null after informing the cashier.
   *
   * A SYNCING flag is only trusted while it is fresh (see SYNCING_STALE_MS
   * in lib/offline/db): the flush that owned an older one died with its
   * page before it could restore PENDING, so the entry is recovered to
   * PENDING on the spot instead of staying uneditable until some future
   * sync succeeds.
   */
  const loadPendingEntryForAction = async (row: InvoiceRow) => {
    const entry = row.clientRef
      ? await getOutboxEntry(row.clientRef).catch(() => undefined)
      : undefined;
    if (!entry) {
      showToast('⚠️ This offline invoice is no longer queued — it may have already synced.');
      void loadPendingInvoices();
      return null;
    }
    if (entry.status === 'SYNCING') {
      const recovered = await recoverStaleSyncingEntry(entry).catch(() => entry);
      if (recovered.status === 'SYNCING') {
        showToast('⏳ Invoice is syncing — try again in a moment');
        return null;
      }
      return recovered;
    }
    return entry;
  };

  const handleOpenEditModal = async (order: Order) => {
    if (!canUpdateOrders) return;
    const row = order as InvoiceRow;
    if (row.pendingSync) {
      // Prefill comes from the row, but only open once the entry is known
      // to still be queued and not mid-sync.
      if (!(await loadPendingEntryForAction(row))) return;
    }
    setEditingOrder(order);
    setEditOrderType(order.orderType || 'DINE_IN');
    setEditCustomerName(order.customerName || '');
    setEditCustomerPhone(order.customerPhone || '');
    setEditDeliveryAddress(order.deliveryAddress || '');
    setEditDineInTag(order.dineInTag || '');
    setEditNotes(order.notes || '');
    setEditPaymentStatus(order.paymentStatus || 'PAID');
    setEditPaymentMethod(order.paymentMethod || 'CASH');
    setEditTaxRate(order.taxRate !== undefined ? order.taxRate : 0);
    setEditServiceChargeAmount(order.serviceCharge !== undefined ? order.serviceCharge : 0);
    setEditDeliveryChargeAmount(order.deliveryCharge !== undefined ? order.deliveryCharge : (order.orderType === 'DELIVERY' ? 150 : 0));
    // Older invoices may only carry a flat discount amount. Derive the
    // percentage from it so the editor can show and adjust the same discount.
    const storedDiscountPercent = Math.min(100, Math.max(0, Number(order.discountPercent) || 0));
    const storedDiscountAmount = Math.max(0, Number(order.discountAmount) || 0);
    const orderSubtotal = Math.max(0, Number(order.subtotal) || 0);
    const derivedDiscountPercent =
      orderSubtotal > 0
        ? Math.min(100, +((storedDiscountAmount / orderSubtotal) * 100).toFixed(2))
        : 0;
    setEditDiscountPercent(
      storedDiscountPercent > 0 ? storedDiscountPercent : derivedDiscountPercent
    );
    setEditItems(order.items ? JSON.parse(JSON.stringify(order.items)) : []);
    setSelectedMenuItemToAdd(
      menuItems[0]?.id ? `menu:${menuItems[0].id}` : activeDeals[0]?.id ? `deal:${activeDeals[0].id}` : ''
    );
    setPaymentClientId(`invoice-remaining-${order.id}-${Date.now()}`);
    setPayingRemaining(false);
    setEditModalOpen(true);
  };

  const handleDeleteOrder = async (order: Order) => {
    if (!canCancelOrders) return;
    const row = order as InvoiceRow;
    if (row.pendingSync) {
      // Pending-sync invoice: it exists only in this device's outbox, so
      // deleting discards the queued sale locally — the server is never
      // called (it has never seen this invoice).
      if (!(await loadPendingEntryForAction(row))) return;
      if (
        confirm(
          `Are you sure you want to delete offline Sale Invoice #${row.orderNumber}? It has not synced yet, so this discards the sale completely.`
        )
      ) {
        await removeOutbox(row.clientRef!);
        dispatch(removeOrder(order.id));
        await loadPendingInvoices();
        showToast(`🗑️ Offline Sale Invoice #${row.orderNumber} deleted — it will not sync.`);
      }
      return;
    }
    if (confirm(`Are you sure you want to void / delete Sale Invoice #${order.orderNumber} from the database?`)) {
      dispatch(removeOrder(order.id));
      await orderApi.deleteOrder(order.id);
      queryClient.invalidateQueries({ queryKey: ['orders'] });
      showToast(`🗑️ Sale Invoice #${order.orderNumber} deleted from database.`);
    }
  };

  // Edit item helpers
  const handleUpdateItemQty = (itemId: string, delta: number) => {
    setEditItems((prev) =>
      prev
        .map((item) => {
          if (item.id === itemId) {
            const newQty = item.quantity + delta;
            return newQty > 0 ? { ...item, quantity: newQty } : null;
          }
          return item;
        })
        .filter(Boolean) as OrderItem[]
    );
  };

  const handleRemoveEditItem = (itemId: string) => {
    setEditItems((prev) => prev.filter((i) => i.id !== itemId));
  };

  const handleAddItemToInvoice = () => {
    if (!selectedMenuItemToAdd) return;

    if (selectedMenuItemToAdd.startsWith('deal:')) {
      const dealId = selectedMenuItemToAdd.slice(5);
      const dealToAdd = activeDeals.find((d) => d.id === dealId);
      if (!dealToAdd) return;

      setEditItems((prev) => {
        const existing = prev.find((i) => i.dealId === dealToAdd.id);
        if (existing) {
          return prev.map((i) =>
            i.dealId === dealToAdd.id ? { ...i, quantity: i.quantity + 1 } : i
          );
        }
        return [
          ...prev,
          {
            id: `oi-${Math.random().toString(36).substring(2, 7)}`,
            dealId: dealToAdd.id,
            isDeal: true,
            dealComponents: dealToAdd.items?.map(
              (di) => `${di.quantity}x ${di.menuItem?.name || 'Item'}`
            ),
            name: dealToAdd.name,
            quantity: 1,
            price: dealToAdd.price,
            unitPrice: dealToAdd.price,
          },
        ];
      });
      return;
    }

    const menuId = selectedMenuItemToAdd.startsWith('menu:')
      ? selectedMenuItemToAdd.slice(5)
      : selectedMenuItemToAdd;
    const itemToAdd = menuItems.find((m) => m.id === menuId);
    if (!itemToAdd) return;

    setEditItems((prev) => {
      const existing = prev.find((i) => i.menuItemId === itemToAdd.id && !i.dealId);
      if (existing) {
        return prev.map((i) =>
          i.menuItemId === itemToAdd.id && !i.dealId ? { ...i, quantity: i.quantity + 1 } : i
        );
      }
      return [
        ...prev,
        {
          id: `oi-${Math.random().toString(36).substring(2, 7)}`,
          menuItemId: itemToAdd.id,
          name: itemToAdd.name,
          quantity: 1,
          price: itemToAdd.price,
          unitPrice: itemToAdd.price,
        },
      ];
    });
  };

  // Recalculate invoice financials
  const editSubtotal = editItems.reduce(
    (sum, item) => sum + (item.unitPrice || item.price) * item.quantity,
    0
  );
  const isEditDineIn = editOrderType === 'DINE_IN';
  const isEditDelivery = editOrderType === 'DELIVERY';

  const editTax = isEditDineIn ? +(editSubtotal * (Math.max(0, editTaxRate) / 100)).toFixed(2) : 0;
  const editServiceCharge = isEditDineIn ? Math.max(0, editServiceChargeAmount) : 0;
  const editDeliveryCharge = isEditDelivery ? Math.max(0, editDeliveryChargeAmount) : 0;
  // Discount is applied to the item subtotal, like the POS checkout screen, so
  // tax/service/delivery continue to be calculated on the undiscounted subtotal.
  const appliedEditDiscountPercent = Math.min(
    100,
    Math.max(0, Number(editDiscountPercent) || 0)
  );
  const editDiscountAmount = +(editSubtotal * appliedEditDiscountPercent / 100).toFixed(2);
  const editTotal = Math.max(
    0,
    +(editSubtotal + editTax + editServiceCharge + editDeliveryCharge - editDiscountAmount).toFixed(2)
  );
  const editPaidAmount =
    editPaymentStatus === 'PAID'
      ? editTotal
      : editPaymentStatus === 'PARTIAL'
      ? Math.min(Number(editingOrder?.totalPaid || 0), editTotal)
      : 0;
  const editRemainingAmount =
    editPaymentStatus === 'UNPAID'
      ? editTotal
      : Math.max(0, +(editTotal - editPaidAmount).toFixed(2));

  const buildUpdatedInvoice = (): Order | null => {
    if (!editingOrder || editItems.length === 0) return null;

    const orderTypeLabels: Record<string, string> = {
      DINE_IN: 'Dine In',
      TAKE_AWAY: 'Take Away',
      DELIVERY: 'Delivery',
    };

    return {
      ...editingOrder,
      orderType: editOrderType,
      orderTypeLabel: orderTypeLabels[editOrderType],
      customerName: editCustomerName.trim() || undefined,
      customerPhone: editCustomerPhone.trim() || undefined,
      deliveryAddress: editDeliveryAddress.trim() || undefined,
      dineInTag: editDineInTag.trim() || undefined,
      notes: editNotes.trim() || undefined,
      paymentStatus: editPaymentStatus,
      paymentMethod: editPaymentMethod,
      items: editItems,
      subtotal: editSubtotal,
      serviceCharge: isEditDineIn ? editServiceCharge : 0,
      serviceChargeRate: 0,
      deliveryCharge: isEditDelivery ? editDeliveryCharge : 0,
      tax: isEditDineIn ? editTax : 0,
      taxRate: isEditDineIn ? editTaxRate : 0,
      discountPercent: appliedEditDiscountPercent,
      discountAmount: editDiscountAmount,
      total: editTotal,
      totalPaid: editPaidAmount,
      amountDue: editRemainingAmount,
      status: editPaymentStatus === 'PAID' ? 'paid' : editingOrder.status,
    };
  };

  /**
   * Save an edited pending-sync invoice back into its outbox entry instead
   * of the server. The sync engine replays entry.payload + entry.payment,
   * so the edits are applied onto the stored payload (preserving its id,
   * clientId/clientRef, orderNumber, server and timestamps) and the payment
   * instruction is kept consistent with the corrected total — that is what
   * makes the synced invoice match what the cashier sees here.
   */
  const persistPendingInvoice = async (updated: InvoiceRow): Promise<Order> => {
    const clientRef = updated.clientRef;
    if (!clientRef) throw new Error('This offline invoice has no queue reference.');
    let entry = await getOutboxEntry(clientRef).catch(() => undefined);
    if (!entry) {
      throw new Error('This offline invoice is no longer queued on this device — it may have already synced.');
    }
    if (entry.status === 'SYNCING') {
      // Same stale-SYNCING recovery as the open guard: only a fresh stamp
      // means a replay is genuinely in flight right now.
      entry = await recoverStaleSyncingEntry(entry).catch(() => entry);
      if (!entry || entry.status === 'SYNCING') {
        throw new Error('Invoice is syncing — try again in a moment');
      }
    }

    const payload: Record<string, any> = {
      ...entry.payload,
      orderType: updated.orderType,
      orderTypeLabel: updated.orderTypeLabel,
      customerName: updated.customerName,
      customerPhone: updated.customerPhone,
      deliveryAddress: updated.deliveryAddress,
      dineInTag: updated.dineInTag,
      notes: updated.notes,
      paymentMethod: updated.paymentMethod,
      items: updated.items,
      subtotal: updated.subtotal,
      serviceCharge: updated.serviceCharge,
      serviceChargeRate: updated.serviceChargeRate,
      deliveryCharge: updated.deliveryCharge,
      tax: updated.tax,
      taxRate: updated.taxRate,
      ...(Number(updated.discountPercent) > 0
        ? { discountPercent: Number(updated.discountPercent) }
        : { discountPercent: undefined }),
      ...(Number(updated.discountAmount) > 0
        ? { discountAmount: Number(updated.discountAmount) }
        : { discountAmount: undefined }),
      total: updated.total,
      updatedAt: new Date().toISOString(),
    };

    let payment = entry.payment;
    if (entry.payment) {
      // The cash was already collected in full at the POS. Keep the replay
      // instruction pointed at the corrected total (same payment clientId,
      // so the server still dedupes it) and the payload's paid state in
      // lockstep — a queued full payment can only ever mean PAID in full.
      payment = { ...entry.payment, amount: updated.total };
      payload.paymentStatus = 'PAID';
      payload.totalPaid = updated.total;
      payload.amountDue = 0;
      payload.status = 'paid';
    } else {
      // Unpaid queued order: no payment instruction exists, so the modal's
      // payment fields are the whole story, exactly as for a server invoice.
      payload.paymentStatus = updated.paymentStatus;
      payload.totalPaid = updated.totalPaid;
      payload.amountDue = updated.amountDue;
      payload.status = updated.status;
    }

    await updateOutbox(clientRef, { payload, payment, status: 'PENDING', lastError: undefined });

    const saved: InvoiceRow = {
      ...updated,
      paymentStatus: payload.paymentStatus,
      totalPaid: payload.totalPaid,
      amountDue: payload.amountDue,
      status: payload.status,
    };
    dispatch(updateOrder(saved));
    await loadPendingInvoices();
    return saved;
  };

  const persistInvoice = async (updated: Order): Promise<Order> => {
    if (!canUpdateOrders) throw new Error('Insufficient permissions: missing orders.update');
    if ((updated as InvoiceRow).pendingSync) {
      return persistPendingInvoice(updated as InvoiceRow);
    }
    dispatch(updateOrder(updated));
    // Keep the net total, but do not send discount fields for staff who cannot
    // modify discounts; the backend preserves the stored discount in that case.
    const apiPayload = canApplyDiscount
      ? updated
      : { ...updated, discountPercent: undefined, discountAmount: undefined };
    await orderApi.updateOrder(updated.id, apiPayload);
    queryClient.invalidateQueries({ queryKey: ['orders'] });
    return updated;
  };

  const handleSaveInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canUpdateOrders) {
      alert('You do not have permission to update orders.');
      return;
    }
    const updated = buildUpdatedInvoice();
    if (!updated) {
      alert('An invoice must have at least 1 item.');
      return;
    }

    try {
      await persistInvoice(updated);
    } catch (err: any) {
      console.error('Failed to save invoice:', err);
      alert(err?.response?.data?.error || err?.message || 'Failed to save the invoice.');
      return;
    }
    setEditModalOpen(false);
    setEditingOrder(null);
    showToast(
      (updated as InvoiceRow).pendingSync
        ? `✅ Offline Sale Invoice #${updated.orderNumber} updated — it will sync with these changes.`
        : `✅ Sale Invoice #${updated.orderNumber} saved & updated in Database!`
    );
  };

  const handlePayRemaining = async () => {
    if (!canUpdateOrders) {
      alert('You do not have permission to update orders.');
      return;
    }
    if (!editingOrder || payingRemaining || editRemainingAmount <= 0.01) return;
    if ((editingOrder as InvoiceRow).pendingSync) {
      // A queued invoice has no server order to pay against yet; its
      // payment state is settled by saving the edit (see persistPendingInvoice).
      showToast('⏳ This invoice has not synced yet — adjust its payment status and save; the payment is recorded when it syncs.');
      return;
    }
    if (editingOrder.settledToCredit) {
      alert('This order was settled to customer credit. Collect the balance from Customer Dues & Receivables.');
      return;
    }

    const updated = buildUpdatedInvoice();
    if (!updated) {
      alert('An invoice must have at least 1 item before recording a payment.');
      return;
    }

    setPayingRemaining(true);
    try {
      // Save any edits first so the payment matches the total shown in this form.
      await persistInvoice(updated);
      setEditingOrder(updated);

      const payRes: any = await paymentApi.createPayment({
        orderId: updated.id,
        amount: editRemainingAmount,
        method: editPaymentMethod || 'CASH',
        clientId: paymentClientId || undefined,
      });

      if (!payRes?.duplicate) {
        const settledOrder = payRes?.order;
        const finalTotalPaid = settledOrder
          ? Number(settledOrder.totalPaid ?? 0)
          : +(getPaidAmount(updated) + editRemainingAmount).toFixed(2);

        dispatch(
          updatePaymentStatus({
            id: updated.id,
            paymentStatus: 'PAID',
            paymentMethod: editPaymentMethod || 'CASH',
            totalPaid: finalTotalPaid,
            amountDue: settledOrder ? Number(settledOrder.amountDue ?? 0) : 0,
            settledToCredit: Boolean(settledOrder?.settledToCredit ?? updated.settledToCredit),
            change: 0,
          })
        );
      }

      queryClient.invalidateQueries({ queryKey: ['payments'] });
      queryClient.invalidateQueries({ queryKey: ['orders'] });
      queryClient.invalidateQueries({ queryKey: ['unpaid-orders'] });
      queryClient.invalidateQueries({ queryKey: ['dues'] });

      setEditModalOpen(false);
      setEditingOrder(null);
      showToast(`✅ Remaining ${formatPKR(editRemainingAmount)} received for invoice #${updated.orderNumber}.`);
    } catch (err: any) {
      console.error('Failed to record remaining payment:', err);
      alert(err?.response?.data?.error || err?.message || 'Failed to record the remaining payment.');
    } finally {
      setPayingRemaining(false);
    }
  };

  const getOrderTypeBadge = (type: string) => {
    switch (type) {
      case 'DINE_IN':
        return <span className="badge badge-open">🍽️ Dine In</span>;
      case 'TAKE_AWAY':
        return <span className="badge badge-open" style={{ background: 'rgba(56, 189, 248, 0.2)', color: '#38bdf8' }}>🛍️ Take Away</span>;
      case 'DELIVERY':
        return <span className="badge badge-open" style={{ background: 'rgba(16, 185, 129, 0.2)', color: '#34d399' }}>🛵 Delivery</span>;
      default:
        return <span className="badge badge-open">{type}</span>;
    }
  };

  const renderPaymentBadge = (order: Order) => {
    const isSettledCredit = Boolean(order.settledToCredit);
    const totalPaid = getPaidAmount(order);
    const total = Number(order.total || 0);
    const amountDue = getDueAmount(order);
    const isPaidInFull =
      order.paymentStatus === 'PAID' || (totalPaid >= total - 0.01 && total > 0);
    const isPartial =
      order.paymentStatus === 'PARTIAL' ||
      (totalPaid > 0 && (amountDue > 0.01 || totalPaid < total - 0.01));

    // 1. Paid in Full
    if (isPaidInFull && amountDue <= 0.01) {
      return (
        <span
          className="badge badge-ready"
          style={{
            background: 'rgba(16, 185, 129, 0.2)',
            color: '#34d399',
            fontWeight: 700,
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
          }}
        >
          ✓ PAID
        </span>
      );
    }

    // 2. Partially Paid (cash partial or advance paid towards udhaar)
    if (isPartial || (totalPaid > 0 && !isPaidInFull)) {
      return (
        <span
          className="badge badge-open"
          style={{
            background: 'rgba(245, 158, 11, 0.2)',
            color: '#fbbf24',
            border: '1px solid rgba(245, 158, 11, 0.4)',
            fontWeight: 700,
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
          }}
        >
          ⚠️ PARTIALLY PAID
        </span>
      );
    }

    // 3. Settled to Udhaar / Customer Credit (0 paid upfront)
    if (isSettledCredit) {
      return (
        <span
          className="badge"
          style={{
            background: 'rgba(99, 102, 241, 0.2)',
            color: '#818cf8',
            border: '1px solid rgba(99, 102, 241, 0.4)',
            fontWeight: 700,
            display: 'inline-flex',
            alignItems: 'center',
            gap: '4px',
          }}
        >
          💳 UDHAAR / CREDIT
        </span>
      );
    }

    // 4. Completely unpaid
    return (
      <span
        className="badge"
        style={{
          background: 'rgba(239, 68, 68, 0.18)',
          color: '#f87171',
          border: '1px solid rgba(239, 68, 68, 0.35)',
          fontWeight: 700,
          display: 'inline-flex',
          alignItems: 'center',
          gap: '4px',
        }}
      >
        ⏳ UNPAID
      </span>
    );
  };

  return (
    <div className="page-container">
      {/* Toast Alert */}
      {toastMessage && (
        <div
          style={{
            padding: '12px 20px',
            marginBottom: '16px',
            borderRadius: 'var(--radius-md)',
            background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.25), rgba(var(--primary-rgb), 0.25))',
            border: '1px solid #10b981',
            color: '#34d399',
            fontWeight: 700,
            fontSize: '14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span>{toastMessage}</span>
          <button
            onClick={() => setToastMessage(null)}
            style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontSize: '16px' }}
          >
            ✕
          </button>
        </div>
      )}

      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px', flexWrap: 'wrap', gap: '16px' }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <h2 style={{ fontSize: '24px', fontWeight: 800 }}>🧾 Sale Invoices & Order History</h2>
            {outboxStats.total > 0 && (
              <span style={{ fontSize: '11px', fontWeight: 700, padding: '4px 10px', borderRadius: '999px', background: 'rgba(245,158,11,0.18)', color: '#fbbf24', border: '1px solid rgba(245,158,11,0.35)' }}>
                {outboxStats.total} pending sync
              </span>
            )}
          </div>
          <p style={{ color: 'var(--text-muted)', fontSize: '13px' }}>
            All invoices and live modifications are stored directly in the backend database.
          </p>
          {outboxStats.total > 0 && (
            <p style={{ color: outboxStats.failed > 0 ? '#f87171' : 'var(--text-muted)', fontSize: '12px', marginTop: '4px' }}>
              {online
                ? outboxStats.failed > 0
                  ? `Some offline invoices could not sync (${outboxStats.failed} need attention). ${lastSyncError ? `Last error: ${lastSyncError}` : ''}`
                  : 'Offline invoices are queued and will sync automatically.'
                : 'Offline invoices are saved on this device and will sync when internet returns.'}
            </p>
          )}
        </div>
        {outboxStats.total > 0 && online && (
          <button
            className="btn btn-secondary"
            disabled={syncingNow}
            onClick={async () => {
              setSyncingNow(true);
              setLastSyncError(null);
              try {
                const res = await flushOfflineOutbox();
                if (res.failed) setLastSyncError(res.failed);
                await loadPendingInvoices();
              } finally {
                setSyncingNow(false);
              }
            }}
          >
            {syncingNow ? 'Syncing…' : 'Sync now'}
          </button>
        )}
      </div>

      {/* KPI Cards */}
      <div className="grid-cols-4" style={{ marginBottom: '24px' }}>
        <div className="stat-card">
          <div className="stat-icon" style={{ background: 'rgba(var(--primary-rgb), 0.15)', color: 'var(--primary)' }}>
            🧾
          </div>
          <div>
            <div className="stat-val">{totalCount}</div>
            <div className="stat-label">Total Invoices</div>
          </div>
        </div>

        <div className="stat-card">
          <div className="stat-icon" style={{ background: 'rgba(16, 185, 129, 0.15)', color: 'var(--success)' }}>
            💰
          </div>
          <div>
            <div className="stat-val" style={{ color: '#34d399' }}>{formatPKR(totalInvoiced)}</div>
            <div className="stat-label">Total Invoiced (PKR)</div>
          </div>
        </div>

        <div className="stat-card">
          <div className="stat-icon" style={{ background: 'rgba(56, 189, 248, 0.15)', color: '#38bdf8' }}>
            🟢
          </div>
          <div>
            <div className="stat-val" style={{ color: '#38bdf8' }}>{formatPKR(paidRevenue)}</div>
            <div className="stat-label">Paid Collected ({paidOrders.length})</div>
          </div>
        </div>

        <div className="stat-card">
          <div className="stat-icon" style={{ background: 'rgba(99, 102, 241, 0.15)', color: '#818cf8' }}>
            💳
          </div>
          <div>
            <div className="stat-val" style={{ color: '#818cf8' }}>{formatPKR(udhaarAmount)}</div>
            <div className="stat-label">Udhaar ({udhaarOrders.length}) • Due: {formatPKR(unpaidRevenue)}</div>
          </div>
        </div>

        {canViewDeliveryCharges && (
          <div className="stat-card">
            <div className="stat-icon" style={{ background: 'rgba(245, 158, 11, 0.15)', color: '#f59e0b' }}>
              🛵
            </div>
            <div>
              <div className="stat-val" style={{ color: '#f59e0b' }}>{formatPKR(totalDeliveryCharges)}</div>
              <div className="stat-label">Delivery Charges ({deliveryOrdersCount} orders)</div>
            </div>
          </div>
        )}

        {canViewServiceCharges && (
          <div className="stat-card">
            <div className="stat-icon" style={{ background: 'rgba(168, 85, 247, 0.15)', color: '#a855f7' }}>
              🛎️
            </div>
            <div>
              <div className="stat-val" style={{ color: '#a855f7' }}>{formatPKR(totalServiceCharges)}</div>
              <div className="stat-label">Service Charges ({serviceOrdersCount} orders)</div>
            </div>
          </div>
        )}
      </div>

      {/* Filter and Search Bar */}
      <div className="card" style={{ marginBottom: '20px', padding: '16px' }}>
        <div className="filters-bar" style={{ alignItems: 'flex-end' }}>
          <div className="form-group" style={{ flex: '1 1 280px', minWidth: '220px', marginBottom: 0 }}>
            <label className="form-label">Search</label>
            <Input
              type="text"
              size="md"
              prefix="🔍"
              placeholder="Search by invoice #, customer, phone, or item..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          <div className="form-group" style={{ flex: '0 1 190px', minWidth: '170px', marginBottom: 0 }}>
            <label className="form-label">Date</label>
            <Select
              size="md"
              value={dateRange}
              onChange={(e) => setDateRange(e.target.value as InvoiceDateRange)}
            >
              <option value="all">All Dates</option>
              <option value="today">Today</option>
              <option value="yesterday">Yesterday</option>
              <option value="week">Last 7 Days</option>
              <option value="month">This Month</option>
              <option value="custom">Custom Date</option>
            </Select>
          </div>

          {dateRange === 'custom' && (
            <div className="form-group" style={{ flex: '0 1 180px', minWidth: '160px', marginBottom: 0 }}>
              <label className="form-label">Pick Date</label>
              <Input
                type="date"
                size="md"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
              />
            </div>
          )}

          <div className="form-group" style={{ flex: '0 1 190px', minWidth: '170px', marginBottom: 0 }}>
            <label className="form-label">Order Type</label>
            <Select
              size="md"
              value={selectedOrderType}
              onChange={(e) => setSelectedOrderType(e.target.value as 'ALL' | 'DINE_IN' | 'TAKE_AWAY' | 'DELIVERY')}
            >
              <option value="ALL">All Types</option>
              <option value="DINE_IN">Dine In</option>
              <option value="TAKE_AWAY">Take Away</option>
              <option value="DELIVERY">Delivery</option>
            </Select>
          </div>

          <div className="form-group" style={{ flex: '0 1 200px', minWidth: '180px', marginBottom: 0 }}>
            <label className="form-label">Payment Status</label>
            <Select
              size="md"
              value={selectedPaymentStatus}
              onChange={(e) => setSelectedPaymentStatus(e.target.value as 'ALL' | 'PAID' | 'PARTIAL' | 'UDHAAR' | 'UNPAID')}
            >
              <option value="ALL">All Status</option>
              <option value="PAID">Paid</option>
              <option value="PARTIAL">Partially Paid</option>
              <option value="UDHAAR">Udhaar / Credit</option>
              <option value="UNPAID">Unpaid</option>
            </Select>
          </div>
        </div>
        {businessDayStartHour > 0 && (
          <div style={{ marginTop: '10px', fontSize: '11px', color: 'var(--text-muted)', fontWeight: 500 }}>
            Shift day starts {formatBusinessHourLabel(businessDayStartHour)}
          </div>
        )}
      </div>

      {/* Invoices Data Table */}
      <div className="data-table-wrapper">
        <table className="data-table">
          <thead>
            <tr>
              <th>Invoice #</th>
              <th>Date & Time</th>
              <th>Order Type</th>
              <th>Customer / Tag</th>
              <th>Ordered Items</th>
              <th>Subtotal</th>
              <th>Extra Charges</th>
              <th>Total Amount (PKR)</th>
              <th>Payment</th>
              <th style={{ textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {orders.length === 0 && !isLoading ? (
              <tr>
                <td colSpan={10} style={{ textAlign: 'center', padding: '40px 20px', color: 'var(--text-muted)' }}>
                  <div style={{ fontSize: '36px', marginBottom: '8px' }}>🧾</div>
                  <div style={{ fontWeight: 600 }}>No Sale Invoices found</div>
                  <div style={{ fontSize: '12px', marginTop: '4px' }}>
                    Orders created on the POS terminal will appear here.
                  </div>
                </td>
              </tr>
            ) : (
              orders.map((order) => {
                const isPaid = order.paymentStatus === 'PAID';
                const isPendingSync = Boolean((order as InvoiceRow).pendingSync);
                const formattedDate = new Date(order.createdAt).toLocaleString('en-PK', {
                  dateStyle: 'short',
                  timeStyle: 'short',
                });

                const customerTag =
                  order.customerName ||
                  order.dineInTag ||
                  order.deliveryAddress ||
                  'Direct Order';

                return (
                  <tr key={order.id}>
                    <td>
                      <span style={{ fontWeight: 800, color: 'var(--text-primary)', fontSize: '14px' }}>
                        #{order.orderNumber}
                      </span>
                      {isPendingSync && (
                        <div
                          style={{
                            marginTop: '4px',
                            display: 'inline-block',
                            padding: '4px 10px',
                            borderRadius: '999px',
                            background: 'rgba(245, 158, 11, 0.15)',
                            border: '1px solid #f59e0b',
                            color: '#f59e0b',
                            fontSize: '10px',
                            fontWeight: 700,
                          }}
                        >
                          ⏳ Pending sync
                        </div>
                      )}
                    </td>
                    <td style={{ fontSize: '12px', color: 'var(--text-muted)' }}>{formattedDate}</td>
                    <td>{getOrderTypeBadge(order.orderType)}</td>
                    <td>
                      <div style={{ fontWeight: 600, fontSize: '13px' }}>{customerTag}</div>
                      {order.customerPhone && (
                        <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{order.customerPhone}</div>
                      )}
                    </td>
                    <td>
                      <div style={{ fontSize: '12px', maxWidth: '240px', lineHeight: '1.4' }}>
                        {(order.items || []).map((i) => `${i.quantity}x ${i.name}`).join(', ')}
                      </div>
                    </td>
                    <td style={{ color: 'var(--text-secondary)' }}>{formatPKR(order.subtotal)}</td>
                    <td style={{ fontSize: '12px' }}>
                      {order.orderType === 'DINE_IN' && (
                        <div>
                          {order.tax > 0 ? (
                            <div style={{ color: '#38bdf8', fontWeight: 600 }}>
                              Tax: {formatPKR(order.tax)} {order.taxRate ? `(${order.taxRate}%)` : ''}
                            </div>
                          ) : null}
                          {order.serviceCharge > 0 ? (
                            <div style={{ color: 'var(--accent)', fontWeight: 600 }}>
                              SC: {formatPKR(order.serviceCharge)}
                            </div>
                          ) : null}
                          {!order.tax && !order.serviceCharge && <span style={{ color: 'var(--text-muted)' }}>-</span>}
                        </div>
                      )}
                      {order.orderType === 'DELIVERY' && (
                        <div style={{ color: order.deliveryCharge ? '#38bdf8' : 'var(--text-muted)', fontWeight: order.deliveryCharge ? 600 : 400 }}>
                          {order.deliveryCharge ? `Del: ${formatPKR(order.deliveryCharge)}` : '-'}
                        </div>
                      )}
                      {order.orderType === 'TAKE_AWAY' && <span style={{ color: 'var(--text-muted)' }}>-</span>}
                    </td>
                    <td>
                      <span style={{ fontWeight: 900, color: '#34d399', fontSize: '15px' }}>
                        {formatPKR(order.total)}
                      </span>
                    </td>
                    <td>{renderPaymentBadge(order)}</td>
                    <td style={{ textAlign: 'right' }}>
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '6px' }}>
                        <button
                          className="btn btn-secondary btn-sm"
                          onClick={() => handleOpenReceipt(order)}
                          title="View and Print Thermal Customer & Kitchen Slips"
                        >
                          🖨️ Slips
                        </button>
                        {canUpdateOrders && (
                          <button
                            className="btn btn-primary btn-sm"
                            onClick={() => handleOpenEditModal(order)}
                            title="Edit Items, Quantities, and Details of Invoice"
                          >
                            ✏️ Edit
                          </button>
                        )}
                        {canCancelOrders && (
                          <button
                            className="btn btn-danger btn-sm"
                            onClick={() => handleDeleteOrder(order)}
                            title="Void / Delete this invoice"
                          >
                            🗑️
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Lazily loads the next 50 invoices when scrolled into view */}
      <div
        style={{
          marginTop: '16px',
          padding: '12px 16px',
          background: 'var(--bg-secondary)',
          borderRadius: 'var(--radius-lg)',
          border: '1px solid var(--border-color)',
        }}
      >
        <div style={{ fontSize: '13px', color: 'var(--text-secondary)', textAlign: 'center' }}>
          {totalCount === 0
            ? 'No Sale Invoices found'
            : `Showing ${orders.length} of ${totalCount} invoices`}
          {isFetching && !isLoading && orders.length > 0 && (
            <span style={{ marginLeft: '8px', color: 'var(--text-muted)' }}>Updating…</span>
          )}
        </div>
        {!isLoading && orders.length > 0 && (
          <InfiniteScrollSentinel
            hasNextPage={hasNextPage}
            isFetchingNextPage={isFetchingNextPage}
            fetchNextPage={fetchNextPage}
          />
        )}
      </div>

      {/* EDIT INVOICE MODAL */}
      {editModalOpen && editingOrder && (
        <div className="modal-overlay" onClick={() => setEditModalOpen(false)}>
          <div
            className="modal-content"
            style={{ maxWidth: '680px' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <div>
                <h3 className="modal-title">✏️ Edit Sale Invoice #{editingOrder.orderNumber}</h3>
                <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                  Modify dishes, quantities, order type, customer details, discount, and payment status
                </span>
              </div>
              <button className="btn btn-secondary btn-sm" onClick={() => setEditModalOpen(false)}>
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveInvoice}>
              <div className="modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '16px', maxHeight: '68vh', overflowY: 'auto' }}>
                {/* 1. Order Type Selection */}
                <div>
                  <label className="form-label">Order Type</label>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    {(
                      [
                        { type: 'DINE_IN', label: '🍽️ Dine In' },
                        { type: 'TAKE_AWAY', label: '🛍️ Take Away' },
                        { type: 'DELIVERY', label: '🛵 Delivery' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.type}
                        type="button"
                        className={`btn ${editOrderType === opt.type ? 'btn-primary' : 'btn-secondary'}`}
                        style={{ flex: 1 }}
                        onClick={() => setEditOrderType(opt.type)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Contextual Fields */}
                {editOrderType === 'DINE_IN' && (
                  <div className="form-group">
                    <label className="form-label">Seat / Table Tag</label>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="e.g. Seat 2, Patio 1..."
                      value={editDineInTag}
                      onChange={(e) => setEditDineInTag(e.target.value)}
                    />
                  </div>
                )}

                {editOrderType === 'TAKE_AWAY' && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                    <div className="form-group">
                      <label className="form-label">Customer Name</label>
                      <input
                        type="text"
                        className="form-input"
                        placeholder="Customer name..."
                        value={editCustomerName}
                        onChange={(e) => setEditCustomerName(e.target.value)}
                      />
                    </div>
                    <div className="form-group">
                      <label className="form-label">Contact Phone</label>
                      <input
                        type="tel"
                        className="form-input"
                        placeholder="0300-XXXXXXX"
                        value={editCustomerPhone}
                        onChange={(e) => setEditCustomerPhone(e.target.value)}
                      />
                    </div>
                  </div>
                )}

                {editOrderType === 'DELIVERY' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                      <div className="form-group">
                        <label className="form-label">Customer Name</label>
                        <input
                          type="text"
                          className="form-input"
                          placeholder="Customer name..."
                          value={editCustomerName}
                          onChange={(e) => setEditCustomerName(e.target.value)}
                        />
                      </div>
                      <div className="form-group">
                        <label className="form-label">Contact Phone</label>
                        <input
                          type="tel"
                          className="form-input"
                          placeholder="0300-XXXXXXX"
                          value={editCustomerPhone}
                          onChange={(e) => setEditCustomerPhone(e.target.value)}
                        />
                      </div>
                    </div>
                    <div className="form-group">
                      <label className="form-label">Delivery Drop-off Address</label>
                      <input
                        type="text"
                        className="form-input"
                        placeholder="House / Street / Area..."
                        value={editDeliveryAddress}
                        onChange={(e) => setEditDeliveryAddress(e.target.value)}
                      />
                    </div>
                  </div>
                )}

                {/* 2. Items Editor */}
                <div style={{ background: 'var(--bg-secondary)', padding: '14px', borderRadius: 'var(--radius-md)', border: '1px solid var(--border-color)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                    <h4 style={{ fontSize: '14px', fontWeight: 800 }}>Invoice Items ({editItems.length})</h4>
                  </div>

                  {/* Add dish or deal dropdown */}
                  <div style={{ display: 'flex', gap: '8px', marginBottom: '14px' }}>
                    <select
                      className="form-select"
                      style={{ flex: 1 }}
                      value={selectedMenuItemToAdd}
                      onChange={(e) => setSelectedMenuItemToAdd(e.target.value)}
                    >
                      {activeDeals.length > 0 && (
                        <optgroup label="🎁 Deals & Combos">
                          {activeDeals.map((d) => (
                            <option key={`deal:${d.id}`} value={`deal:${d.id}`}>
                              🎁 {d.name} (Deal) - {formatPKR(d.price)}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      <optgroup label="🍽️ Menu Items">
                        {menuItems.map((m) => (
                          <option key={`menu:${m.id}`} value={`menu:${m.id}`}>
                            {m.name} ({m.category}) - {formatPKR(m.price)}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={handleAddItemToInvoice}
                      disabled={!selectedMenuItemToAdd}
                    >
                      + Add to Invoice
                    </button>
                  </div>

                  {/* Items List */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {editItems.map((item) => (
                      <div
                        key={item.id}
                        style={{
                          background: 'rgba(0,0,0,0.25)',
                          padding: '10px 12px',
                          borderRadius: 'var(--radius-md)',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          border: '1px solid var(--border-color)',
                        }}
                      >
                        <div style={{ flex: 1 }}>
                          <div style={{ fontWeight: 700, fontSize: '13px' }}>{item.name}</div>
                          <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                            {formatPKR(item.unitPrice || item.price)} each • Total: {formatPKR((item.unitPrice || item.price) * item.quantity)}
                          </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ padding: '2px 8px', height: '26px' }}
                            onClick={() => handleUpdateItemQty(item.id, -1)}
                          >
                            -
                          </button>
                          <span style={{ fontWeight: 800, minWidth: '20px', textAlign: 'center' }}>
                            {item.quantity}
                          </span>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            style={{ padding: '2px 8px', height: '26px' }}
                            onClick={() => handleUpdateItemQty(item.id, 1)}
                          >
                            +
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            style={{ padding: '2px 8px', height: '26px', marginLeft: '6px' }}
                            onClick={() => handleRemoveEditItem(item.id)}
                            title="Remove item"
                          >
                            ✕
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* 3. Discount (same orders.discount permission as POS) */}
                {canApplyDiscount && (
                  <div
                    style={{
                      background: 'var(--bg-box-alt)',
                      padding: '12px 14px',
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--border-color)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                      <label className="form-label" style={{ marginBottom: 0 }}>
                        🏷️ Discount (%):
                      </label>
                      <span style={{ fontSize: '12px', fontWeight: 800, color: '#f87171' }}>
                        {appliedEditDiscountPercent}% = -{formatPKR(editDiscountAmount)}
                      </span>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                      <div style={{ position: 'relative', flex: 1 }}>
                        <input
                          type="number"
                          min="0"
                          max="100"
                          step="0.5"
                          className="form-input"
                          style={{ padding: '6px 28px 6px 10px', fontSize: '13px', fontWeight: 700 }}
                          value={editDiscountPercent === 0 ? '' : editDiscountPercent}
                          placeholder="0"
                          onChange={(e) =>
                            setEditDiscountPercent(
                              Math.min(100, Math.max(0, parseFloat(e.target.value) || 0))
                            )
                          }
                        />
                        <span
                          style={{
                            position: 'absolute',
                            right: '10px',
                            top: '50%',
                            transform: 'translateY(-50%)',
                            fontWeight: 700,
                            fontSize: '12px',
                            color: 'var(--text-muted)',
                          }}
                        >
                          %
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: '4px' }}>
                        {[0, 5, 10, 15].map((p) => (
                          <button
                            key={p}
                            type="button"
                            className={`btn btn-sm ${
                              appliedEditDiscountPercent === p ? 'btn-primary' : 'btn-secondary'
                            }`}
                            style={{ padding: '4px 7px', fontSize: '11px', fontWeight: 700 }}
                            onClick={() => setEditDiscountPercent(p)}
                          >
                            {p}%
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {/* 4. Payment Status */}
                <div className="form-group">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                    <label className="form-label" style={{ margin: 0 }}>Payment Status</label>
                    {editingOrder.settledToCredit && (
                      <span style={{ fontSize: '11px', color: '#818cf8', fontWeight: 700 }}>
                        💳 Settled to Udhaar / Customer Credit
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: '6px' }}>
                    <button
                      type="button"
                      className={`btn btn-sm ${editPaymentStatus === 'PAID' ? 'btn-success' : 'btn-secondary'}`}
                      style={{ flex: 1 }}
                      onClick={() => setEditPaymentStatus('PAID')}
                    >
                      ✓ PAID
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm ${editPaymentStatus === 'PARTIAL' ? 'btn-primary' : 'btn-secondary'}`}
                      style={{ flex: 1 }}
                      onClick={() => setEditPaymentStatus('PARTIAL')}
                    >
                      🟡 PARTIAL
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm ${editPaymentStatus === 'UNPAID' ? 'btn-warning' : 'btn-secondary'}`}
                      style={{ flex: 1 }}
                      onClick={() => setEditPaymentStatus('UNPAID')}
                    >
                      ⏳ UNPAID
                    </button>
                  </div>
                </div>

                {editPaymentStatus === 'PARTIAL' && !editingOrder.settledToCredit && editRemainingAmount > 0.01 && !(editingOrder as InvoiceRow).pendingSync && (
                  <div
                    style={{
                      background: 'rgba(245, 158, 11, 0.08)',
                      border: '1px solid rgba(245, 158, 11, 0.35)',
                      borderRadius: 'var(--radius-md)',
                      padding: '12px 14px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '10px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                      <div style={{ fontSize: '13px', fontWeight: 800, color: '#fbbf24' }}>
                        💵 Pay Remaining: {formatPKR(editRemainingAmount)}
                      </div>
                      <select
                        className="input-field"
                        style={{ width: '120px', minHeight: '36px', padding: '0 8px' }}
                        value={editPaymentMethod}
                        onChange={(e) => setEditPaymentMethod(e.target.value)}
                        aria-label="Remaining payment method"
                      >
                        <option value="CASH">CASH</option>
                        <option value="CARD">CARD</option>
                        <option value="QR">QR</option>
                        <option value="ONLINE">ONLINE</option>
                      </select>
                    </div>
                    <button
                      type="button"
                      className="btn btn-success btn-sm"
                      onClick={handlePayRemaining}
                      disabled={payingRemaining}
                    >
                      {payingRemaining
                        ? 'Recording payment…'
                        : `✓ Pay Remaining ${formatPKR(editRemainingAmount)}`}
                    </button>
                  </div>
                )}

                {/* DINE IN EDIT CHARGES: Tax (%) + Service Charges (PKR) */}
                {isEditDineIn && (
                  <div
                    style={{
                      background: 'var(--bg-box-alt)',
                      padding: '12px 14px',
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--border-color)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '12px',
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                        <label className="form-label" style={{ marginBottom: 0 }}>
                          🏛️ Tax Rate (%):
                        </label>
                        <span style={{ fontSize: '12px', fontWeight: 800, color: '#38bdf8' }}>
                          {editTaxRate}% = {formatPKR(editTax)}
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <div style={{ position: 'relative', flex: 1 }}>
                          <input
                            type="number"
                            min="0"
                            max="100"
                            step="0.5"
                            className="form-input"
                            style={{ padding: '6px 28px 6px 10px', fontSize: '13px', fontWeight: 700 }}
                            value={editTaxRate === 0 ? '' : editTaxRate}
                            placeholder="0"
                            onChange={(e) => setEditTaxRate(Math.max(0, parseFloat(e.target.value) || 0))}
                          />
                          <span style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', fontWeight: 700, fontSize: '12px', color: 'var(--text-muted)' }}>
                            %
                          </span>
                        </div>
                        <div style={{ display: 'flex', gap: '4px' }}>
                          {[0, 5, 13, 16].map((p) => (
                            <button
                              key={p}
                              type="button"
                              className={`btn btn-sm ${editTaxRate === p ? 'btn-primary' : 'btn-secondary'}`}
                              style={{ padding: '4px 7px', fontSize: '11px', fontWeight: 700 }}
                              onClick={() => setEditTaxRate(p)}
                            >
                              {p}%
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '10px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                        <label className="form-label" style={{ marginBottom: 0 }}>
                          🛎️ Service Charges (PKR):
                        </label>
                        <span style={{ fontSize: '12px', fontWeight: 800, color: 'var(--accent)' }}>
                          {formatPKR(editServiceCharge)}
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                        <div style={{ position: 'relative', flex: 1 }}>
                          <input
                            type="number"
                            min="0"
                            step="10"
                            className="form-input"
                            style={{ padding: '6px 42px 6px 10px', fontSize: '13px', fontWeight: 700 }}
                            value={editServiceChargeAmount === 0 ? '' : editServiceChargeAmount}
                            placeholder="0"
                            onChange={(e) => setEditServiceChargeAmount(Math.max(0, parseFloat(e.target.value) || 0))}
                          />
                          <span style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', fontWeight: 700, fontSize: '11px', color: 'var(--text-muted)' }}>
                            PKR
                          </span>
                        </div>
                        <div style={{ display: 'flex', gap: '4px' }}>
                          {[0, 100, 200, 300].map((amt) => (
                            <button
                              key={amt}
                              type="button"
                              className={`btn btn-sm ${editServiceChargeAmount === amt ? 'btn-primary' : 'btn-secondary'}`}
                              style={{ padding: '4px 6px', fontSize: '11px', fontWeight: 700 }}
                              onClick={() => setEditServiceChargeAmount(amt)}
                            >
                              {amt === 0 ? '0' : `${amt}`}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* DELIVERY EDIT CHARGES: Delivery Charges (PKR) */}
                {isEditDelivery && (
                  <div
                    style={{
                      background: 'var(--bg-box-alt)',
                      padding: '12px 14px',
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--border-color)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '8px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                      <label className="form-label" style={{ marginBottom: 0 }}>
                        🛵 Delivery Charges (PKR):
                      </label>
                      <span style={{ fontSize: '12px', fontWeight: 800, color: '#38bdf8' }}>
                        {formatPKR(editDeliveryCharge)}
                      </span>
                    </div>
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                      <div style={{ position: 'relative', flex: 1 }}>
                        <input
                          type="number"
                          min="0"
                          step="10"
                          className="form-input"
                          style={{ padding: '6px 42px 6px 10px', fontSize: '13px', fontWeight: 700 }}
                          value={editDeliveryChargeAmount === 0 ? '' : editDeliveryChargeAmount}
                          placeholder="0"
                          onChange={(e) => setEditDeliveryChargeAmount(Math.max(0, parseFloat(e.target.value) || 0))}
                        />
                        <span style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', fontWeight: 700, fontSize: '11px', color: 'var(--text-muted)' }}>
                          PKR
                        </span>
                      </div>
                      <div style={{ display: 'flex', gap: '4px' }}>
                        {[0, 100, 150, 200].map((amt) => (
                          <button
                            key={amt}
                            type="button"
                            className={`btn btn-sm ${editDeliveryChargeAmount === amt ? 'btn-primary' : 'btn-secondary'}`}
                            style={{ padding: '4px 6px', fontSize: '11px', fontWeight: 700 }}
                            onClick={() => setEditDeliveryChargeAmount(amt)}
                          >
                            {amt === 0 ? 'Free' : `${amt}`}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                <div className="form-group">
                  <label className="form-label">Kitchen & Special Notes</label>
                  <input
                    type="text"
                    className="form-input"
                    value={editNotes}
                    onChange={(e) => setEditNotes(e.target.value)}
                    placeholder="Instructions, allergens, special requests..."
                  />
                </div>

                {/* Financial Summary */}
                <div
                  style={{
                    background: 'var(--bg-box-alt)',
                    padding: '14px 16px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-color)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: 'var(--text-secondary)' }}>
                    <span>Subtotal</span>
                    <span>{formatPKR(editSubtotal)}</span>
                  </div>

                  {isEditDineIn && (
                    <>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: 'var(--text-secondary)' }}>
                        <span>Tax ({editTaxRate}%)</span>
                        <span style={{ color: editTax > 0 ? '#38bdf8' : 'inherit', fontWeight: editTax > 0 ? 700 : 400 }}>
                          {formatPKR(editTax)}
                        </span>
                      </div>
                      {editServiceCharge > 0 && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: 'var(--text-secondary)' }}>
                          <span>Service Charges</span>
                          <span style={{ color: 'var(--accent)', fontWeight: 700 }}>{formatPKR(editServiceCharge)}</span>
                        </div>
                      )}
                    </>
                  )}

                  {isEditDelivery && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: 'var(--text-secondary)' }}>
                      <span>Delivery Charges</span>
                      <span style={{ color: editDeliveryCharge > 0 ? '#38bdf8' : 'inherit', fontWeight: editDeliveryCharge > 0 ? 700 : 400 }}>
                        {formatPKR(editDeliveryCharge)}
                      </span>
                    </div>
                  )}

                  {editDiscountAmount > 0 && (
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: 'var(--text-secondary)' }}>
                      <span>Discount ({appliedEditDiscountPercent}%)</span>
                      <span style={{ color: '#f87171', fontWeight: 700 }}>
                        -{formatPKR(editDiscountAmount)}
                      </span>
                    </div>
                  )}

                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: '18px',
                      fontWeight: 900,
                      color: '#10b981',
                      paddingTop: '6px',
                      borderTop: '1px dashed var(--border-color)',
                    }}
                  >
                    <span>Recalculated Total</span>
                    <span>{formatPKR(editTotal)}</span>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: '14px',
                      fontWeight: 700,
                      color: '#34d399',
                      marginTop: '8px',
                    }}
                  >
                    <span>Amount Paid</span>
                    <span>{formatPKR(editPaidAmount)}</span>
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: '14px',
                      fontWeight: 700,
                      color: '#f87171',
                      marginTop: '4px',
                    }}
                  >
                    <span>Remaining Amount</span>
                    <span>{formatPKR(editRemainingAmount)}</span>
                  </div>
                </div>
              </div>

              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setEditModalOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary">
                  Save Changes to Database
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Dual Printable Receipt Modal */}
      <ReceiptModal
        isOpen={receiptOpen}
        onClose={() => setReceiptOpen(false)}
        receiptData={receiptData}
      />
    </div>
  );
};

export default SaleInvoicesPage;
