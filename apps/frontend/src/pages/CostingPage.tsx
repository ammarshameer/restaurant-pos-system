import React, { useState, useEffect } from 'react';
import {
  costingApi,
  CostingSummary,
  MenuCostItem,
  InventoryValuationResponse,
  CostingTransactionItem,
  ProfitLossReport,
} from '../api/costing.api';
import { formatPKR } from '../utils/format';
import { useSelector } from 'react-redux';
import { useQuery } from '@tanstack/react-query';
import { RootState } from '../store/store';
import { settingsApi } from '../api/settings.api';
import { getBusinessDayRange } from '../utils/businessDay';

export const CostingPage: React.FC = () => {
  const user = useSelector((state: RootState) => state.auth.user);
  const { data: branding } = useQuery({
    queryKey: ['business-branding'],
    queryFn: () => settingsApi.getBranding(),
    staleTime: 30_000,
  });
  const businessDayStartHour = branding?.businessDayStartHour ?? user?.businessDayStartHour ?? 0;
  const perms = user?.permissions || [];
  const canSeeProfit = Boolean(user?.isOwnerRole || user?.role === 'OWNER' || perms.includes('profit.view'));

  const [activeTab, setActiveTab] = useState<'overview' | 'menu' | 'inventory' | 'transactions' | 'profit-loss'>('overview');
  const [dateRange, setDateRange] = useState<'today' | '7d' | '30d' | 'all'>('30d');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');

  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<CostingSummary | null>(null);
  const [menuItems, setMenuItems] = useState<MenuCostItem[]>([]);
  const [inventoryVal, setInventoryVal] = useState<InventoryValuationResponse | null>(null);
  const [transactions, setTransactions] = useState<CostingTransactionItem[]>([]);
  const [transPage, setTransPage] = useState(1);
  const [transTotal, setTransTotal] = useState(0);

  // Profit & Loss state
  const [pnlMonth, setPnlMonth] = useState<string>(new Date().toISOString().slice(0, 7));
  const [pnlReport, setPnlReport] = useState<ProfitLossReport | null>(null);
  const [pnlLoading, setPnlLoading] = useState<boolean>(false);

  useEffect(() => {
    const mapped = dateRange === '7d' ? 'week' : dateRange;
    const bounds = getBusinessDayRange(mapped, undefined, businessDayStartHour);
    if (!bounds) {
      setStartDate('');
      setEndDate('');
    } else {
      setStartDate(bounds.start.toISOString());
      setEndDate(bounds.end.toISOString());
    }
  }, [dateRange, businessDayStartHour]);

  const loadPnl = async () => {
    setPnlLoading(true);
    try {
      const res = await costingApi.profitLoss(pnlMonth);
      setPnlReport(res);
    } catch (err) {
      console.error('Failed to load profit and loss:', err);
    } finally {
      setPnlLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'profit-loss') {
      loadPnl();
    } else {
      loadData();
    }
  }, [activeTab, startDate, endDate, transPage, pnlMonth]);

  const loadData = async () => {
    setLoading(true);
    try {
      if (activeTab === 'overview') {
        const res = await costingApi.summary(startDate || undefined, endDate || undefined);
        setSummary(res);
      } else if (activeTab === 'menu') {
        const res = await costingApi.menu();
        setMenuItems(res);
      } else if (activeTab === 'inventory') {
        const res = await costingApi.inventory();
        setInventoryVal(res);
      } else if (activeTab === 'transactions') {
        const res = await costingApi.transactions({
          page: transPage,
          limit: 20,
          startDate: startDate || undefined,
          endDate: endDate || undefined,
        });
        setTransactions(res.data);
        setTransTotal(res.totalCount);
      }
    } catch (err) {
      console.error('Failed to load costing data:', err);
    } finally {
      setLoading(false);
    }
  };

  const getMarginBadge = (marginPercent: number) => {
    if (marginPercent >= 65) {
      return (
        <span
          className="badge"
          style={{ background: 'rgba(16, 185, 129, 0.2)', color: '#34d399', fontWeight: 700 }}
        >
          {marginPercent.toFixed(1)}% High
        </span>
      );
    }
    if (marginPercent >= 45) {
      return (
        <span
          className="badge"
          style={{ background: 'rgba(56, 189, 248, 0.2)', color: '#38bdf8', fontWeight: 700 }}
        >
          {marginPercent.toFixed(1)}% Healthy
        </span>
      );
    }
    return (
      <span
        className="badge"
        style={{ background: 'rgba(239, 68, 68, 0.2)', color: '#f87171', fontWeight: 700 }}
      >
        {marginPercent.toFixed(1)}% Low
      </span>
    );
  };

  return (
    <div className="page-container">
      {/* Header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px', flexWrap: 'wrap', gap: '16px' }}>
        <div>
          <h2 style={{ fontSize: '24px', fontWeight: 800 }}>💰 Recipe Costing & Food Margins</h2>
          <p style={{ color: 'var(--text-muted)', fontSize: '13px' }}>
            Real-time COGS, recipe ingredient analysis, inventory valuation, and dish profitability
          </p>
        </div>

        {/* Date Filter */}
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          {(['today', '7d', '30d', 'all'] as const).map((r) => (
            <button
              key={r}
              className={`btn btn-sm ${dateRange === r ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setDateRange(r)}
            >
              {r === 'today' ? 'Today' : r === '7d' ? 'Last 7 Days' : r === '30d' ? 'Last 30 Days' : 'All Time'}
            </button>
          ))}
        </div>
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', gap: '8px', borderBottom: '1px solid var(--border-color)', marginBottom: '20px' }}>
        <button
          className={`btn ${activeTab === 'overview' ? 'btn-primary' : 'btn-secondary'}`}
          style={{ borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }}
          onClick={() => setActiveTab('overview')}
        >
          📊 Costing Overview
        </button>
        <button
          className={`btn ${activeTab === 'menu' ? 'btn-primary' : 'btn-secondary'}`}
          style={{ borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }}
          onClick={() => setActiveTab('menu')}
        >
          🍽️ Menu Recipe Costing
        </button>
        <button
          className={`btn ${activeTab === 'inventory' ? 'btn-primary' : 'btn-secondary'}`}
          style={{ borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }}
          onClick={() => setActiveTab('inventory')}
        >
          📦 Inventory Valuation
        </button>
        <button
          className={`btn ${activeTab === 'transactions' ? 'btn-primary' : 'btn-secondary'}`}
          style={{ borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }}
          onClick={() => setActiveTab('transactions')}
        >
          🧾 Order Margins
        </button>
        {canSeeProfit && (
          <button
            className={`btn ${activeTab === 'profit-loss' ? 'btn-primary' : 'btn-secondary'}`}
            style={{ borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }}
            onClick={() => setActiveTab('profit-loss')}
          >
            📈 Monthly Profit & Loss
          </button>
        )}
      </div>

      {/* OVERVIEW TAB */}
      {activeTab === 'overview' && summary && (
        <div>
          <div className="grid-cols-4" style={{ marginBottom: '24px' }}>
            <div className="stat-card">
              <div className="stat-icon" style={{ background: 'rgba(56, 189, 248, 0.15)', color: '#38bdf8' }}>
                💵
              </div>
              <div>
                <div className="stat-val">{formatPKR(summary.netSales)}</div>
                <div className="stat-label">Net Revenue</div>
              </div>
            </div>

            <div className="stat-card">
              <div className="stat-icon" style={{ background: 'rgba(239, 68, 68, 0.15)', color: '#f87171' }}>
                📉
              </div>
              <div>
                <div className="stat-val" style={{ color: '#f87171' }}>{formatPKR(summary.cogs)}</div>
                <div className="stat-label">Food Cost (COGS)</div>
              </div>
            </div>

            <div className="stat-card">
              <div className="stat-icon" style={{ background: 'rgba(16, 185, 129, 0.15)', color: '#34d399' }}>
                📈
              </div>
              <div>
                <div className="stat-val" style={{ color: '#34d399' }}>{formatPKR(summary.grossProfit)}</div>
                <div className="stat-label">Gross Profit</div>
              </div>
            </div>

            <div className="stat-card">
              <div className="stat-icon" style={{ background: 'rgba(var(--primary-rgb), 0.15)', color: 'var(--primary)' }}>
                🎯
              </div>
              <div>
                <div className="stat-val">{summary.grossMarginPercent.toFixed(1)}%</div>
                <div className="stat-label">Gross Margin %</div>
              </div>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '16px' }}>
            <div style={{ background: 'var(--bg-secondary)', padding: '20px', borderRadius: 'var(--radius-lg)', border: '1px solid var(--border-color)' }}>
              <h3 style={{ fontSize: '16px', fontWeight: 700, marginBottom: '14px' }}>Sales & Cost Breakdown</h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                  <span style={{ color: 'var(--text-muted)' }}>Gross Sales</span>
                  <span style={{ fontWeight: 600 }}>{formatPKR(summary.grossSales)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                  <span style={{ color: 'var(--text-muted)' }}>Discounts Given</span>
                  <span style={{ color: '#f87171', fontWeight: 600 }}>- {formatPKR(summary.discounts)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                  <span style={{ color: 'var(--text-muted)' }}>Refunds</span>
                  <span style={{ color: '#f87171', fontWeight: 600 }}>- {formatPKR(summary.refunds)}</span>
                </div>
                <div style={{ borderTop: '1px dashed var(--border-color)', paddingTop: '8px', display: 'flex', justifyContent: 'space-between', fontSize: '14px', fontWeight: 700 }}>
                  <span>Net Sales</span>
                  <span style={{ color: '#38bdf8' }}>{formatPKR(summary.netSales)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginTop: '6px' }}>
                  <span style={{ color: 'var(--text-muted)' }}>Food Cost %</span>
                  <span style={{ fontWeight: 700, color: summary.foodCostPercent > 35 ? '#f87171' : '#34d399' }}>
                    {summary.foodCostPercent.toFixed(1)}%
                  </span>
                </div>
              </div>
            </div>

            <div style={{ background: 'var(--bg-secondary)', padding: '20px', borderRadius: 'var(--radius-lg)', border: '1px solid var(--border-color)' }}>
              <h3 style={{ fontSize: '16px', fontWeight: 700, marginBottom: '14px' }}>Operational Metrics</h3>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                  <span style={{ color: 'var(--text-muted)' }}>Total Orders</span>
                  <span style={{ fontWeight: 600 }}>{summary.transactionCount}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                  <span style={{ color: 'var(--text-muted)' }}>Average Ticket Size</span>
                  <span style={{ fontWeight: 600 }}>{formatPKR(summary.averageTicket)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                  <span style={{ color: 'var(--text-muted)' }}>Tax Collected</span>
                  <span style={{ fontWeight: 600 }}>{formatPKR(summary.tax)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                  <span style={{ color: 'var(--text-muted)' }}>Service Charges</span>
                  <span style={{ fontWeight: 600 }}>{formatPKR(summary.serviceCharge)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                  <span style={{ color: 'var(--text-muted)' }}>Delivery Charges</span>
                  <span style={{ fontWeight: 600 }}>{formatPKR(summary.deliveryCharge)}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MENU COSTING TAB */}
      {activeTab === 'menu' && (
        <div className="data-table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th>Menu Dish</th>
                <th>Category</th>
                <th>Selling Price</th>
                <th>Recipe Cost</th>
                <th>Profit Margin</th>
                <th>Food Cost %</th>
                <th>Margin %</th>
                <th>Ingredients</th>
              </tr>
            </thead>
            <tbody>
              {menuItems.length === 0 ? (
                <tr>
                  <td colSpan={8} style={{ textAlign: 'center', padding: '30px', color: 'var(--text-muted)' }}>
                    No menu items found. Add items and recipes to calculate costs.
                  </td>
                </tr>
              ) : (
                menuItems.map((item) => (
                  <tr key={item.id}>
                    <td style={{ fontWeight: 700 }}>{item.name}</td>
                    <td style={{ color: 'var(--text-muted)' }}>{item.categoryName}</td>
                    <td style={{ fontWeight: 700 }}>{formatPKR(item.price)}</td>
                    <td style={{ color: '#f87171' }}>{formatPKR(item.recipeCost)}</td>
                    <td style={{ color: '#34d399', fontWeight: 700 }}>{formatPKR(item.margin)}</td>
                    <td>{item.costPercent.toFixed(1)}%</td>
                    <td>{getMarginBadge(item.marginPercent)}</td>
                    <td>
                      <span className="badge badge-secondary">
                        {item.ingredientsCount} {item.ingredientsCount === 1 ? 'ingredient' : 'ingredients'}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* INVENTORY VALUATION TAB */}
      {activeTab === 'inventory' && inventoryVal && (
        <div>
          <div className="grid-cols-3" style={{ marginBottom: '20px' }}>
            <div className="stat-card">
              <div className="stat-icon" style={{ background: 'rgba(16, 185, 129, 0.15)', color: '#34d399' }}>
                📦
              </div>
              <div>
                <div className="stat-val" style={{ color: '#34d399' }}>{formatPKR(inventoryVal.totalInventoryValue)}</div>
                <div className="stat-label">Total Inventory Asset Value</div>
              </div>
            </div>

            <div className="stat-card">
              <div className="stat-icon" style={{ background: 'rgba(239, 68, 68, 0.15)', color: '#f87171' }}>
                ⚠️
              </div>
              <div>
                <div className="stat-val" style={{ color: '#f87171' }}>{inventoryVal.lowStockCount}</div>
                <div className="stat-label">Low Stock Alerts</div>
              </div>
            </div>

            <div className="stat-card">
              <div className="stat-icon" style={{ background: 'rgba(56, 189, 248, 0.15)', color: '#38bdf8' }}>
                📋
              </div>
              <div>
                <div className="stat-val">{inventoryVal.totalItemsCount}</div>
                <div className="stat-label">Tracked Stock Items</div>
              </div>
            </div>
          </div>

          <div className="data-table-wrapper">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Item Name</th>
                  <th>Category</th>
                  <th>Stock on Hand</th>
                  <th>Cost / Unit</th>
                  <th>Total Valuation</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {inventoryVal.items.map((item) => (
                  <tr key={item.id}>
                    <td style={{ fontWeight: 700 }}>{item.name}</td>
                    <td style={{ color: 'var(--text-muted)' }}>{item.category || '-'}</td>
                    <td>
                      {item.quantity} {item.unit}
                    </td>
                    <td>{formatPKR(item.costPerUnit)} / {item.unit}</td>
                    <td style={{ fontWeight: 700, color: '#34d399' }}>{formatPKR(item.stockValue)}</td>
                    <td>
                      {item.isLowStock ? (
                        <span className="badge" style={{ background: 'rgba(239, 68, 68, 0.2)', color: '#f87171' }}>
                          ⚠️ Low Stock
                        </span>
                      ) : (
                        <span className="badge" style={{ background: 'rgba(16, 185, 129, 0.2)', color: '#34d399' }}>
                          ✓ In Stock
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TRANSACTIONS TAB */}
      {activeTab === 'transactions' && (
        <div className="data-table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th>Order #</th>
                <th>Date & Time</th>
                <th>Type</th>
                <th>Customer</th>
                <th>Items</th>
                <th>Order Revenue</th>
                <th>COGS (Cost)</th>
                <th>Net Margin</th>
                <th>Margin %</th>
              </tr>
            </thead>
            <tbody>
              {transactions.length === 0 ? (
                <tr>
                  <td colSpan={9} style={{ textAlign: 'center', padding: '30px', color: 'var(--text-muted)' }}>
                    No order transactions found for this period.
                  </td>
                </tr>
              ) : (
                transactions.map((tr) => (
                  <tr key={tr.id}>
                    <td style={{ fontWeight: 800 }}>#{tr.orderNumber}</td>
                    <td style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                      {new Date(tr.createdAt).toLocaleString()}
                    </td>
                    <td>
                      <span className="badge badge-secondary">{tr.orderType}</span>
                    </td>
                    <td>{tr.customerName || 'Direct Customer'}</td>
                    <td>{tr.itemCount}</td>
                    <td style={{ fontWeight: 700 }}>{formatPKR(tr.total)}</td>
                    <td style={{ color: '#f87171' }}>{formatPKR(tr.cogs)}</td>
                    <td style={{ color: '#34d399', fontWeight: 700 }}>{formatPKR(tr.margin)}</td>
                    <td>{getMarginBadge(tr.marginPercent)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* PROFIT & LOSS TAB */}
      {activeTab === 'profit-loss' && (
        <div>
          {/* Month selector & Refresh */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--bg-card, #1e293b)', padding: '16px 20px', borderRadius: '12px', border: '1px solid var(--border-color)', marginBottom: '24px', flexWrap: 'wrap', gap: '16px' }}>
            <div>
              <label style={{ fontSize: '12px', color: 'var(--text-muted)', display: 'block', marginBottom: '4px' }}>Reporting Month</label>
              <input
                type="month"
                value={pnlMonth}
                onChange={(e) => setPnlMonth(e.target.value)}
                className="form-control"
                style={{ padding: '6px 12px', borderRadius: '8px', border: '1px solid var(--border-color)', background: 'var(--bg-main)', color: '#fff' }}
              />
            </div>

            <button
              onClick={loadPnl}
              disabled={pnlLoading}
              className="btn btn-secondary btn-sm"
              style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
            >
              <span>🔄</span> {pnlLoading ? 'Computing...' : 'Refresh Statement'}
            </button>
          </div>

          {pnlLoading ? (
            <div style={{ padding: '48px', textAlign: 'center', color: 'var(--text-muted)' }}>
              Calculating monthly profit & loss statement...
            </div>
          ) : !pnlReport ? (
            <div style={{ padding: '48px', textAlign: 'center', color: 'var(--text-muted)' }}>
              No data available for month {pnlMonth}.
            </div>
          ) : (
            <div>
              {/* Financial KPI Cards */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '16px', marginBottom: '24px' }}>
                <div style={{ background: 'var(--bg-card, #1e293b)', padding: '20px', borderRadius: '12px', border: '1px solid var(--border-color)' }}>
                  <div style={{ fontSize: '13px', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Net Revenue</div>
                  <div style={{ fontSize: '26px', fontWeight: 800, marginTop: '8px', color: '#f8fafc' }}>
                    {formatPKR(pnlReport.summary.netSales)}
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '4px' }}>
                    Gross: {formatPKR(pnlReport.summary.grossSales)}
                  </div>
                </div>

                <div style={{ background: 'var(--bg-card, #1e293b)', padding: '20px', borderRadius: '12px', border: '1px solid var(--border-color)' }}>
                  <div style={{ fontSize: '13px', color: '#f87171', textTransform: 'uppercase' }}>Cost of Goods (COGS)</div>
                  <div style={{ fontSize: '26px', fontWeight: 800, marginTop: '8px', color: '#f87171' }}>
                    {formatPKR(pnlReport.summary.cogs)}
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '4px' }}>
                    Recipe & sale costs
                  </div>
                </div>

                <div style={{ background: 'var(--bg-card, #1e293b)', padding: '20px', borderRadius: '12px', border: '1px solid var(--border-color)' }}>
                  <div style={{ fontSize: '13px', color: '#38bdf8', textTransform: 'uppercase' }}>Gross Profit</div>
                  <div style={{ fontSize: '26px', fontWeight: 800, marginTop: '8px', color: '#38bdf8' }}>
                    {formatPKR(pnlReport.summary.grossProfit)}
                  </div>
                  <div style={{ fontSize: '12px', color: '#38bdf8', marginTop: '4px' }}>
                    {pnlReport.summary.grossMarginPercent}% gross margin
                  </div>
                </div>

                <div style={{ background: 'var(--bg-card, #1e293b)', padding: '20px', borderRadius: '12px', border: '1px solid var(--border-color)' }}>
                  <div style={{ fontSize: '13px', color: '#fbbf24', textTransform: 'uppercase' }}>Operating Expenses</div>
                  <div style={{ fontSize: '26px', fontWeight: 800, marginTop: '8px', color: '#fbbf24' }}>
                    {formatPKR(pnlReport.summary.totalExpenses)}
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '4px' }}>
                    Overheads & Payroll
                  </div>
                </div>

                <div style={{ background: 'var(--bg-card, #1e293b)', padding: '20px', borderRadius: '12px', border: '1px solid var(--border-color)' }}>
                  <div style={{ fontSize: '13px', color: pnlReport.summary.netProfit >= 0 ? '#34d399' : '#f87171', textTransform: 'uppercase' }}>
                    Net Profit / (Loss)
                  </div>
                  <div style={{ fontSize: '26px', fontWeight: 800, marginTop: '8px', color: pnlReport.summary.netProfit >= 0 ? '#10b981' : '#ef4444' }}>
                    {formatPKR(pnlReport.summary.netProfit)}
                  </div>
                  <div style={{ fontSize: '12px', color: pnlReport.summary.netProfit >= 0 ? '#10b981' : '#ef4444', marginTop: '4px' }}>
                    {pnlReport.summary.netMarginPercent}% net margin
                  </div>
                </div>
              </div>

              {/* Two Column Layout: Income Statement & Balance / Cash Flow */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: '20px' }}>
                {/* Income Statement Table */}
                <div style={{ background: 'var(--bg-card, #1e293b)', padding: '24px', borderRadius: '12px', border: '1px solid var(--border-color)' }}>
                  <h3 style={{ fontSize: '16px', fontWeight: 800, margin: '0 0 16px 0', borderBottom: '1px solid var(--border-color)', paddingBottom: '10px' }}>
                    📄 Income Statement ({pnlMonth})
                  </h3>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '14px' }}>
                    <div style={{ fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', fontSize: '12px', marginTop: '4px' }}>
                      Revenue
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>Gross Sales & Charges</span>
                      <span style={{ fontWeight: 600 }}>{formatPKR(pnlReport.summary.grossSales)}</span>
                    </div>
                    {pnlReport.summary.discounts > 0 && (
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)' }}>
                        <span>Less: Discounts</span>
                        <span>-{formatPKR(pnlReport.summary.discounts)}</span>
                      </div>
                    )}
                    {pnlReport.summary.refunds > 0 && (
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)' }}>
                        <span>Less: Refunds</span>
                        <span>-{formatPKR(pnlReport.summary.refunds)}</span>
                      </div>
                    )}
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: '6px' }}>
                      <span>Net Sales</span>
                      <span>{formatPKR(pnlReport.summary.netSales)}</span>
                    </div>

                    <div style={{ fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', fontSize: '12px', marginTop: '12px' }}>
                      Cost of Goods Sold (COGS)
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', color: '#f87171' }}>
                      <span>Food & Recipe Cost (costAtSale)</span>
                      <span>-{formatPKR(pnlReport.summary.cogs)}</span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: '6px', color: '#38bdf8' }}>
                      <span>Gross Profit ({pnlReport.summary.grossMarginPercent}%)</span>
                      <span>{formatPKR(pnlReport.summary.grossProfit)}</span>
                    </div>

                    <div style={{ fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', fontSize: '12px', marginTop: '12px' }}>
                      Operating Expenses
                    </div>
                    {pnlReport.expensesByCategory.length === 0 ? (
                      <div style={{ fontSize: '13px', color: 'var(--text-muted)', fontStyle: 'italic' }}>
                        No non-voided paid expenses recorded this month.
                      </div>
                    ) : (
                      pnlReport.expensesByCategory.map((cat) => (
                        <div key={cat.categoryId} style={{ display: 'flex', justifyContent: 'space-between' }}>
                          <span>
                            {cat.categoryName} {cat.isSystem && <span style={{ fontSize: '11px', color: '#c084fc' }}>[Payroll]</span>}
                          </span>
                          <span style={{ fontWeight: 600 }}>{formatPKR(cat.amount)}</span>
                        </div>
                      ))
                    )}
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 700, borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: '6px', color: '#fbbf24' }}>
                      <span>Total Operating Expenses</span>
                      <span>-{formatPKR(pnlReport.summary.totalExpenses)}</span>
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800, fontSize: '16px', borderTop: '2px solid var(--border-color)', paddingTop: '10px', marginTop: '8px', color: pnlReport.summary.netProfit >= 0 ? '#10b981' : '#ef4444' }}>
                      <span>NET OPERATING PROFIT</span>
                      <span>{formatPKR(pnlReport.summary.netProfit)}</span>
                    </div>
                  </div>
                </div>

                {/* Cash Flow vs Receivables & Labor Card */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
                  {/* Cash vs Receivables */}
                  <div style={{ background: 'var(--bg-card, #1e293b)', padding: '24px', borderRadius: '12px', border: '1px solid var(--border-color)' }}>
                    <h3 style={{ fontSize: '16px', fontWeight: 800, margin: '0 0 16px 0', borderBottom: '1px solid var(--border-color)', paddingBottom: '10px' }}>
                      💰 Cash Flow vs Customer Credit (Receivables)
                    </h3>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '14px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>Total Cash Inflow Collected</span>
                        <span style={{ fontWeight: 700, color: '#10b981' }}>{formatPKR(pnlReport.cashFlowVsDues.totalCashCollected)}</span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: 'var(--text-muted)', paddingLeft: '12px' }}>
                        <span>• Direct POS Order Payments</span>
                        <span>{formatPKR(pnlReport.cashFlowVsDues.regularPayments)}</span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: 'var(--text-muted)', paddingLeft: '12px' }}>
                        <span>• Customer Dues / Udhaar Settlements</span>
                        <span>{formatPKR(pnlReport.cashFlowVsDues.duesPaymentsCollected)}</span>
                      </div>

                      <div style={{ borderTop: '1px solid rgba(255,255,255,0.08)', margin: '4px 0' }} />

                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>New Credit / Udhaar Extended</span>
                        <span style={{ fontWeight: 600, color: '#fbbf24' }}>{formatPKR(pnlReport.cashFlowVsDues.newCreditCharges)}</span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>Total Outstanding Customer Receivables</span>
                        <span style={{ fontWeight: 700, color: '#f87171' }}>{formatPKR(pnlReport.cashFlowVsDues.totalOutstandingDues)}</span>
                      </div>
                    </div>
                  </div>

                  {/* Real Payroll / Labor Details */}
                  <div style={{ background: 'var(--bg-card, #1e293b)', padding: '24px', borderRadius: '12px', border: '1px solid var(--border-color)' }}>
                    <h3 style={{ fontSize: '16px', fontWeight: 800, margin: '0 0 16px 0', borderBottom: '1px solid var(--border-color)', paddingBottom: '10px' }}>
                      💼 Real Payroll & Labor Cost Integration
                    </h3>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '14px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>Month Payroll Run Status</span>
                        <span className="badge badge-secondary">{pnlReport.payrollLabor.payrollRunStatus}</span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>Real Labor Cost</span>
                        <span style={{ fontWeight: 700, color: '#38bdf8' }}>{formatPKR(pnlReport.payrollLabor.realLaborCost)}</span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                        <span>Recorded in Salaries Expense</span>
                        <span style={{ fontWeight: 600 }}>{formatPKR(pnlReport.payrollLabor.recordedSalariesExpense)}</span>
                      </div>
                      <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '4px' }}>
                        ℹ️ No double counting: Salaries come exclusively from finalized Payroll runs.
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default CostingPage;
