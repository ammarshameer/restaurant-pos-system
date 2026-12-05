import React, { useEffect, useState, useMemo, useRef } from 'react';
import { Routes, Route, NavLink, useNavigate, useLocation, Navigate } from 'react-router-dom';
import { useSelector, useDispatch } from 'react-redux';
import { RootState } from './store/store';
import { logout, loginSuccess, updateUserPreferences } from './store/slices/authSlice';
import { setMenuItems } from './store/slices/menuSlice';
import { setOrders } from './store/slices/orderSlice';
import { setDeals } from './store/slices/dealSlice';
import { menuApi } from './api/menu.api';
import { orderApi } from './api/order.api';
import { socketClient } from './lib/socket';
import {
  clearSession,
  exitSupportMode,
  getAccessToken,
  getRefreshToken,
  getPlatformAccessToken,
  getStoredUser,
  isSupportMode,
} from './lib/session';
import { api } from './lib/api';
import RequirePermission from './components/RequirePermission';
import RequireFeature from './components/RequireFeature';
import { settingsApi } from './api/settings.api';
import { startOfflineSync } from './lib/offline/sync';
import { cacheReceiptBranding } from './lib/receiptBranding';
import { purgeLegacyTenantStorage } from './lib/tenantStorage';
import { usePermission } from './lib/permissions';
import { formatPersonName } from './utils/format';
import { PALETTE_OPTIONS } from './lib/themePalettes';

// Tenant Pages
// Login and the POS terminal are the landing experience, so they stay in the
// main bundle. Every other page is lazy-loaded on first visit so the initial
// download stays small and the POS opens fast.
import LoginPage from './pages/LoginPage';
import PosPage from './pages/PosPage';

const SaleInvoicesPage = React.lazy(() => import('./pages/SaleInvoicesPage'));
const KitchenPage = React.lazy(() => import('./pages/KitchenPage'));
const MenuPage = React.lazy(() => import('./pages/MenuPage'));
const InventoryPage = React.lazy(() => import('./pages/InventoryPage'));
const EmployeesPage = React.lazy(() => import('./pages/EmployeesPage'));
const PaymentsPage = React.lazy(() => import('./pages/PaymentsPage'));
const AnalyticsPage = React.lazy(() => import('./pages/AnalyticsPage'));
const DealsPage = React.lazy(() => import('./pages/DealsPage'));
const RolesPage = React.lazy(() => import('./pages/RolesPage'));
const SettingsPage = React.lazy(() => import('./pages/SettingsPage'));
const OwnerProfilePage = React.lazy(() => import('./pages/OwnerProfilePage'));
const ForbiddenPage = React.lazy(() => import('./pages/ForbiddenPage'));
const FeatureNotAllowedPage = React.lazy(() => import('./pages/FeatureNotAllowedPage'));
const CustomersPage = React.lazy(() => import('./pages/CustomersPage'));
const CostingPage = React.lazy(() => import('./pages/CostingPage'));
const DuesPage = React.lazy(() => import('./pages/DuesPage'));
const ExpensesPage = React.lazy(() =>
  import('./pages/ExpensesPage').then((m) => ({ default: m.ExpensesPage }))
);
const PayrollPage = React.lazy(() =>
  import('./pages/PayrollPage').then((m) => ({ default: m.PayrollPage }))
);
const OnlineOrdersPage = React.lazy(() =>
  import('./pages/OnlineOrdersPage').then((m) => ({ default: m.OnlineOrdersPage }))
);
const WebsiteSettingsPage = React.lazy(() =>
  import('./pages/WebsiteSettingsPage').then((m) => ({ default: m.WebsiteSettingsPage }))
);
const PublicMenuPage = React.lazy(() => import('./pages/public/PublicMenuPage'));

// Platform Pages
const PlatformLoginPage = React.lazy(() => import('./pages/PlatformLoginPage'));
const PlatformDashboardPage = React.lazy(() => import('./pages/PlatformDashboardPage'));

// Shown while a lazy page chunk is being downloaded.
const PageFallback: React.FC = () => (
  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', minHeight: 200, color: '#888', fontSize: 14 }}>
    Loading…
  </div>
);

export const App: React.FC = () => {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const { user, isAuthenticated } = useSelector((state: RootState) => state.auth);
  const canViewMenu = usePermission('menu.view');
  const canViewOrders = usePermission('orders.view');

  const [liveAlert, setLiveAlert] = useState<string | null>(null);
  const [appVersion, setAppVersion] = useState(__APP_VERSION__);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const themeMenuRef = useRef<HTMLDivElement | null>(null);

  // Offline outbox sync runs for any signed-in tenant session: it checks in
  // for a fresh permit on start/online and replays queued invoices FIFO.
  useEffect(() => {
    if (!isAuthenticated) return;
    startOfflineSync();
  }, [isAuthenticated]);

  useEffect(() => {
    if (!isAuthenticated) return;
    void settingsApi.getBranding()
      .then((settings) => {
        cacheReceiptBranding(settings);
      })
      .catch(() => undefined);
  }, [isAuthenticated]);

  // Light and Dark Theme state & Palette state
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    return (localStorage.getItem('pos_theme') as 'dark' | 'light') || 'dark';
  });

  const [palette, setPalette] = useState<string>(() => {
    return localStorage.getItem('pos_palette') || 'espresso';
  });

  useEffect(() => {
    if (user?.themeMode && (user.themeMode === 'light' || user.themeMode === 'dark')) {
      setTheme(user.themeMode);
    }
    if (user?.themePalette) {
      setPalette(user.themePalette);
    }
  }, [user?.themeMode, user?.themePalette]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('pos_theme', theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.setAttribute('data-palette', palette);
    localStorage.setItem('pos_palette', palette);
  }, [palette]);

  // Close the theme picker when clicking outside or pressing Escape.
  useEffect(() => {
    if (!themeMenuOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (themeMenuRef.current && !themeMenuRef.current.contains(event.target as Node)) {
        setThemeMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setThemeMenuOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [themeMenuOpen]);

  const handleSelectThemeMode = (mode: 'dark' | 'light') => {
    setTheme(mode);
    dispatch(updateUserPreferences({ themeMode: mode }));
  };

  const handleSelectPalette = (paletteId: string) => {
    setPalette(paletteId);
    dispatch(updateUserPreferences({ themePalette: paletteId }));
  };

  // Old unscoped caches can contain another business's data. Drop them once.
  useEffect(() => {
    purgeLegacyTenantStorage();
  }, []);

  // Restore stored auth session on mount
  useEffect(() => {
    const storedToken = getAccessToken();
    const storedUser = getStoredUser();
    if (storedToken && storedUser && !isAuthenticated) {
      try {
        dispatch(loginSuccess({ user: storedUser, token: storedToken }));
      } catch (e) {
        clearSession();
      }
    }
  }, [dispatch, isAuthenticated]);

  // Hydrate only records the signed-in user is permitted to read.
  useEffect(() => {
    const token = getAccessToken();
    if (!isAuthenticated || !token || !user?.restaurantId) return;

    // Never let data from the previously selected business survive a switch.
    dispatch(setMenuItems([]));
    dispatch(setOrders([]));
    dispatch(setDeals([]));

    if (!canViewMenu && !canViewOrders) return;

    const hydrateData = async () => {
      try {
        const [dbMenu, dbOrders] = await Promise.all([
          canViewMenu ? menuApi.getMenu() : Promise.resolve([]),
          canViewOrders ? orderApi.getAllOrders() : Promise.resolve([]),
        ]);
        dispatch(setMenuItems(Array.isArray(dbMenu) ? dbMenu : []));
        dispatch(setOrders(Array.isArray(dbOrders) ? dbOrders : []));
      } catch (e) {
        console.warn('Data hydration error:', e);
      }
    };
    hydrateData();
  }, [dispatch, isAuthenticated, user?.restaurantId, canViewMenu, canViewOrders]);

  // Connect socket and listen for low stock alerts only when authenticated
  useEffect(() => {
    if (!isAuthenticated) {
      socketClient.disconnect();
      return;
    }

    const token = getAccessToken();
    if (token) {
      socketClient.connect(token);
      const socket = socketClient.getSocket();
      if (socket) {
        const handleAlert = (data: any) => {
          setLiveAlert(data.message || `⚠️ Low stock: ${data.name}`);
          setTimeout(() => setLiveAlert(null), 8000);
        };
        socket.on('inventory:alert', handleAlert);
        return () => {
          socket.off('inventory:alert', handleAlert);
        };
      }
    }
  }, [isAuthenticated]);

  const handleLogout = () => {
    socketClient.disconnect();
    const wasSupportSession = isSupportMode();
    const refreshToken = getRefreshToken();
    if (refreshToken) {
      void api.post('/auth/logout', { refreshToken }).catch(() => undefined);
    }
    clearSession();
    dispatch(logout());
    navigate(wasSupportSession ? '/platform' : '/login', { replace: true });
  };

  // Determine user's first permitted route
  const firstPermittedRoute = useMemo((): string => {
    if (!user) return '/login';
    const perms = new Set(user.permissions || []);
    if (user.isOwnerRole || perms.has('pos.use')) return '/pos';
    if (perms.has('kitchen.view')) return '/kitchen';
    if (perms.has('invoices.view') || perms.has('orders.view')) return '/invoices';
    if (perms.has('payments.view') || perms.has('payments.process')) return '/payments';
    if (perms.has('menu.view')) return '/menu';
    if (perms.has('deals.view')) return '/deals';
    if (perms.has('customers.view') || perms.has('customers.manage')) return '/customers';
    if (perms.has('inventory.view')) return '/inventory';
    if (perms.has('dues.view')) return '/dues';
    if (perms.has('costing.view')) return '/costing';
    if (perms.has('expenses.view')) return '/expenses';
    if (perms.has('payroll.view')) return '/payroll';
    if (perms.has('employees.view')) return '/employees';
    if (perms.has('roles.view') || perms.has('roles.manage')) return '/roles';
    if (perms.has('settings.manage')) return '/settings';
    if (perms.has('analytics.view')) return '/analytics';
    return '/pos';
  }, [user]);

  // Permission helpers for sidebar
  const permsSet = useMemo(() => new Set(user?.permissions || []), [user]);

  const canSeePos = permsSet.has('pos.use');
  const canSeeInvoices = permsSet.has('invoices.view') || permsSet.has('orders.view');
  const canSeeKitchen = permsSet.has('kitchen.view');
  const canSeePayments = permsSet.has('payments.view') || permsSet.has('payments.process');
  const canSeeMenu = permsSet.has('menu.view');
  const canSeeDeals = permsSet.has('deals.view');
  const canSeeInventory = permsSet.has('inventory.view');
  const canSeeCustomers = permsSet.has('customers.view') || permsSet.has('customers.manage');
  const canSeeDues = permsSet.has('dues.view');
  const canSeeCosting = permsSet.has('costing.view');
  const canSeeExpenses = permsSet.has('expenses.view');
  const canSeePayroll = permsSet.has('payroll.view');
  const canSeeEmployees = permsSet.has('employees.view');
  const canSeeRoles = permsSet.has('roles.view') || permsSet.has('roles.manage');
  const canSeeSettings = permsSet.has('settings.manage');
  const ownerProfileAllowed =
    user?.isOwnerRole === true &&
    !user?.supportMode &&
    !isSupportMode() &&
    (user?.features?.includes('settings') ?? false) &&
    permsSet.has('settings.manage');
  const canSeeAnalytics = permsSet.has('analytics.view');
  const canSeeWebsite =
    (user?.features?.includes('website') ?? true) &&
    (permsSet.has('weborders.view') || permsSet.has('weborders.manage') || permsSet.has('website.settings'));

  // ============================================
  // 0. PUBLIC MENU PAGE (no login — /m/:slug)
  // ============================================
  if (location.pathname.startsWith('/m/')) {
    return (
      <div className="public-menu-scroll" style={{ height: '100vh', overflowY: 'auto', overflowX: 'hidden' }}>
        <React.Suspense fallback={<PageFallback />}>
          <Routes>
            <Route path="/m/:slug" element={<PublicMenuPage />} />
          </Routes>
        </React.Suspense>
      </div>
    );
  }

  // ============================================
  // 1. PLATFORM ROUTE HANDLING
  // ============================================
  if (location.pathname === '/platform/login') {
    if (getPlatformAccessToken()) {
      return <Navigate to="/platform" replace />;
    }
    return (
      <React.Suspense fallback={<PageFallback />}>
        <PlatformLoginPage />
      </React.Suspense>
    );
  }

  if (location.pathname.startsWith('/platform')) {
    const platformToken = getPlatformAccessToken();
    if (!platformToken) {
      return <Navigate to="/platform/login" replace />;
    }
    return (
      <React.Suspense fallback={<PageFallback />}>
        <PlatformDashboardPage />
      </React.Suspense>
    );
  }

  // ============================================
  // 2. TENANT LOGIN ROUTE HANDLING
  // ============================================
  const hasToken = Boolean(getAccessToken());

  if (location.pathname === '/login' || (!isAuthenticated && !hasToken)) {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage appVersion={appVersion} />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  // ============================================
  // 3. TENANT APPLICATION WITH SIDEBAR & GUARDS
  // ============================================
  const getPageTitle = () => {
    switch (location.pathname) {
      case '/pos':
      case '/':
        return '🛒 POS & Order Terminal (Dine In • Take Away • Delivery)';
      case '/invoices':
      case '/sale-invoices':
        return '🧾 Sale Invoices & Billing History';
      case '/kitchen':
        return '🍳 Kitchen Display System (KDS)';
      case '/menu':
        return '📋 Menu & Recipe Management';
      case '/deals':
        return '🎁 Deals & Combo Bundles Management';
      case '/payments':
        return '💵 Cash Register & Receipts';
      case '/inventory':
        return '📦 Inventory & Stock Adjustments';
      case '/customers':
        return '👤 Customers';
      case '/dues':
        return '💳 Customer Dues & Receivables (Udhaar)';
      case '/costing':
        return '📊 Menu & Inventory Costing (COGS)';
      case '/expenses':
        return '💸 Operational Expenses & Bills';
      case '/payroll':
        return '💼 Employee Payroll & Compensation';
      case '/employees':
        return '👥 Staff Directory & Time Clock';
      case '/roles':
        return '🛡️ Roles & Granular Permissions';
      case '/settings':
        return '⚙️ Business Profile & Store Settings';
      case '/owner-profile':
        return '👤 Owner Profile';
      case '/analytics':
        return '📊 Analytics & Sales Reports';
      case '/online-orders':
        return '📥 Online Orders Inbox';
      case '/website-settings':
        return '🌐 Website & WhatsApp Orders';
      case '/forbidden':
        return '🔒 Access Restricted';
      default:
        return user?.restaurantName || 'Restaurant POS System';
    }
  };

  const currentUser = user || {
    firstName: 'Alex',
    lastName: 'Morgan',
    logoUrl: null,
    role: 'WAITER',
    email: 'staff@restaurant.com',
  };

  return (
    <div className="app-layout">
      <div style={{ display: 'flex', flex: 1, minHeight: 0 }}>
        {/* Sidebar Navigation */}
        <aside className="sidebar no-print">
          <div className="sidebar-header">
            {user?.restaurantLogoUrl ? (
              <img
                src={user.restaurantLogoUrl}
                alt="Logo"
                style={{
                  width: '40px',
                  height: '40px',
                  borderRadius: '8px',
                  objectFit: 'contain',
                  background: 'rgba(255, 255, 255, 0.05)',
                  border: '1px solid var(--border-color)',
                }}
              />
            ) : (
              <div className="brand-icon">🍽️</div>
            )}
            <div style={{ overflow: 'hidden' }}>
              <div
                className="brand-title"
                style={{
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  maxWidth: '160px',
                }}
                title={user?.restaurantName || 'Restaurant POS'}
              >
                {user?.restaurantName || 'Restaurant POS'}
              </div>
              <div className="brand-subtitle">
                {user?.restaurantSlug ? `@${user.restaurantSlug}` : 'Dine In • Take Away'}
              </div>
            </div>
          </div>

          <nav className="sidebar-nav">
            {canSeePos && (
              <NavLink to="/pos" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <span className="nav-icon">🛒</span>
                <span>POS / Ordering</span>
              </NavLink>
            )}

            {canSeeInvoices && (
              <NavLink to="/invoices" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <span className="nav-icon">🧾</span>
                <span>Sale Invoices</span>
              </NavLink>
            )}

            {canSeeKitchen && (
              <NavLink to="/kitchen" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <span className="nav-icon">🍳</span>
                <span>Kitchen Display</span>
              </NavLink>
            )}

            {canSeePayments && (
              <NavLink to="/payments" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <span className="nav-icon">💵</span>
                <span>Cash Register</span>
              </NavLink>
            )}

            {canSeeMenu && (
              <NavLink to="/menu" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <span className="nav-icon">📋</span>
                <span>Menu & Recipes</span>
              </NavLink>
            )}

            {canSeeDeals && (
              <NavLink to="/deals" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <span className="nav-icon">🎁</span>
                <span>Deals & Combos</span>
              </NavLink>
            )}

            {canSeeInventory && (
              <NavLink to="/inventory" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <span className="nav-icon">📦</span>
                <span>Inventory Stock</span>
              </NavLink>
            )}

            {canSeeCustomers && (
              <NavLink to="/customers" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <span className="nav-icon">👤</span>
                <span>Customers</span>
              </NavLink>
            )}

            {canSeeDues && (
              <NavLink to="/dues" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <span className="nav-icon">💳</span>
                <span>Dues & Udhaar</span>
              </NavLink>
            )}

            {canSeeCosting && (
              <NavLink to="/costing" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <span className="nav-icon">📊</span>
                <span>Costing</span>
              </NavLink>
            )}

            {canSeeExpenses && (
              <NavLink to="/expenses" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <span className="nav-icon">💸</span>
                <span>Expenses</span>
              </NavLink>
            )}

            {canSeePayroll && (
              <NavLink to="/payroll" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <span className="nav-icon">💼</span>
                <span>Payroll</span>
              </NavLink>
            )}

            {canSeeEmployees && (
              <NavLink to="/employees" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <span className="nav-icon">👥</span>
                <span>Staff & Time Clock</span>
              </NavLink>
            )}

            {canSeeRoles && (
              <NavLink to="/roles" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <span className="nav-icon">🛡️</span>
                <span>Staff Roles</span>
              </NavLink>
            )}

            {canSeeSettings && (
              <NavLink to="/settings" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <span className="nav-icon">⚙️</span>
                <span>Store Settings</span>
              </NavLink>
            )}

            {canSeeWebsite && (
              <NavLink to="/online-orders" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <span className="nav-icon">📥</span>
                <span>Online Orders</span>
              </NavLink>
            )}

            {permsSet.has('website.settings') && (
              <NavLink to="/website-settings" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <span className="nav-icon">🌐</span>
                <span>Website & WhatsApp</span>
              </NavLink>
            )}

            {canSeeAnalytics && (
              <NavLink to="/analytics" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                <span className="nav-icon">📊</span>
                <span>Sales & Analytics</span>
              </NavLink>
            )}
          </nav>

          {/* Sidebar Footer User Info */}
          <div className="sidebar-footer">
            <div className="user-badge">
              <div className="user-avatar" style={{ overflow: 'hidden' }}>
                {currentUser.logoUrl ? (
                  <img
                    src={currentUser.logoUrl}
                    alt="Profile logo"
                    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                  />
                ) : (
                  <>
                    {formatPersonName(currentUser.firstName)?.[0] || 'U'}
                    {formatPersonName(currentUser.lastName)?.[0] || 'S'}
                  </>
                )}
              </div>
              <div className="user-info">
                <div className="user-name">
                  {formatPersonName(currentUser.firstName)} {formatPersonName(currentUser.lastName)}
                </div>
                <div className="user-role">
                  {(currentUser as any).roleName || currentUser.role}
                </div>
              </div>
            </div>

            {ownerProfileAllowed && (
              <button
                className="btn btn-secondary btn-sm"
                style={{ width: '100%', justifyContent: 'center', marginBottom: '8px' }}
                onClick={() => navigate('/owner-profile')}
              >
                👤 My Profile
              </button>
            )}

            <button
              className="btn btn-secondary btn-sm"
              style={{ width: '100%', justifyContent: 'center' }}
              onClick={handleLogout}
            >
              🔒 Switch User / Logout
            </button>
            {(user?.supportMode || isSupportMode()) && (
              <button
                className="btn btn-secondary btn-sm"
                style={{ width: '100%', justifyContent: 'center', marginTop: '8px' }}
                onClick={() => {
                  exitSupportMode();
                  dispatch(logout());
                  navigate('/platform');
                }}
              >
                Exit support mode
              </button>
            )}
            <div className="app-version">Version {appVersion}</div>
          </div>
        </aside>

        {/* Main Content Area */}
        <main className="main-content">
          {/* Top Header Bar */}
          <header className="topbar no-print">
            <div className="page-title">{getPageTitle()}</div>

            <div className="topbar-actions">
              {/* Theme Picker: display mode + accent palettes */}
              <div ref={themeMenuRef} style={{ position: 'relative' }}>
                <button
                  className="theme-toggle-btn"
                  onClick={() => setThemeMenuOpen((open) => !open)}
                  title="Change theme and accent palette"
                  aria-haspopup="true"
                  aria-expanded={themeMenuOpen}
                >
                  <span className="theme-icon-anim">{theme === 'dark' ? '🌙' : '☀️'}</span>
                  <span>{theme === 'dark' ? 'Dark' : 'Light'}</span>
                  <span style={{ fontSize: '10px', opacity: 0.7 }}>▾</span>
                </button>

                {themeMenuOpen && (
                  <div
                    style={{
                      position: 'absolute',
                      top: 'calc(100% + 8px)',
                      right: 0,
                      zIndex: 1000,
                      width: '300px',
                      padding: '14px',
                      borderRadius: '12px',
                      border: '1px solid var(--border-color)',
                      background: 'var(--bg-card)',
                      boxShadow: '0 12px 30px rgba(0, 0, 0, 0.35)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <div
                      style={{
                        fontSize: '11px',
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        letterSpacing: '0.05em',
                        color: 'var(--text-muted)',
                        marginBottom: '8px',
                      }}
                    >
                      Display Mode
                    </div>
                    <div style={{ display: 'flex', gap: '8px', marginBottom: '16px' }}>
                      {(['dark', 'light'] as const).map((mode) => {
                        const selected = theme === mode;
                        return (
                          <button
                            key={mode}
                            type="button"
                            onClick={() => handleSelectThemeMode(mode)}
                            style={{
                              flex: 1,
                              padding: '8px 10px',
                              borderRadius: '8px',
                              border: selected
                                ? '1px solid var(--primary)'
                                : '1px solid var(--border-color)',
                              background: selected ? 'var(--primary-tint)' : 'transparent',
                              color: selected ? 'var(--primary)' : 'var(--text-secondary)',
                              fontWeight: 700,
                              fontSize: '12px',
                              cursor: 'pointer',
                            }}
                          >
                            {mode === 'dark' ? '🌙 Dark' : '☀️ Light'} {selected ? '✓' : ''}
                          </button>
                        );
                      })}
                    </div>

                    <div
                      style={{
                        fontSize: '11px',
                        fontWeight: 700,
                        textTransform: 'uppercase',
                        letterSpacing: '0.05em',
                        color: 'var(--text-muted)',
                        marginBottom: '8px',
                      }}
                    >
                      Accent Theme
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                      {PALETTE_OPTIONS.map((pal) => {
                        const selected = palette === pal.id;
                        return (
                          <button
                            key={pal.id}
                            type="button"
                            title={pal.desc}
                            onClick={() => handleSelectPalette(pal.id)}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '7px',
                              padding: '8px 9px',
                              borderRadius: '8px',
                              border: selected
                                ? '1px solid var(--primary)'
                                : '1px solid var(--border-color)',
                              background: selected ? 'var(--primary-tint)' : 'transparent',
                              color: selected ? 'var(--primary)' : 'var(--text-secondary)',
                              fontSize: '11px',
                              fontWeight: 600,
                              cursor: 'pointer',
                              textAlign: 'left',
                            }}
                          >
                            <span
                              style={{
                                width: '14px',
                                height: '14px',
                                borderRadius: '50%',
                                background: pal.hex,
                                flexShrink: 0,
                                boxShadow: `0 0 6px ${pal.hex}66`,
                              }}
                            />
                            <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {pal.name}
                            </span>
                            {selected && <span style={{ fontWeight: 800 }}>✓</span>}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {liveAlert && (
                <div
                  style={{
                    background: 'rgba(239, 68, 68, 0.2)',
                    color: '#f87171',
                    border: '1px solid rgba(239, 68, 68, 0.4)',
                    padding: '6px 14px',
                    borderRadius: 'var(--radius-md)',
                    fontSize: '12px',
                    fontWeight: 600,
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  <span>{liveAlert}</span>
                  <button
                    style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer' }}
                    onClick={() => setLiveAlert(null)}
                  >
                    ✕
                  </button>
                </div>
              )}

            </div>
          </header>

          {/* Dynamic Route Pages with Permission Checks */}
          <div className="route-container">
            <React.Suspense fallback={<PageFallback />}>
            <Routes>
              <Route path="/" element={<Navigate to={firstPermittedRoute} replace />} />
              <Route
                path="/pos"
                element={
                  <RequirePermission permissions={['pos.use']}>
                    <PosPage />
                  </RequirePermission>
                }
              />
              <Route
                path="/invoices"
                element={
                  <RequirePermission permissions={['invoices.view', 'orders.view']}>
                    <SaleInvoicesPage />
                  </RequirePermission>
                }
              />
              <Route path="/sale-invoices" element={<Navigate to="/invoices" replace />} />
              <Route
                path="/kitchen"
                element={
                  <RequirePermission permissions={['kitchen.view']}>
                    <KitchenPage />
                  </RequirePermission>
                }
              />
              <Route path="/tables" element={<Navigate to="/pos" replace />} />
              <Route
                path="/menu"
                element={
                  <RequirePermission permissions={['menu.view']}>
                    <MenuPage />
                  </RequirePermission>
                }
              />
              <Route
                path="/deals"
                element={
                  <RequirePermission permissions={['deals.view']}>
                    <DealsPage />
                  </RequirePermission>
                }
              />
              <Route
                path="/online-orders"
                element={
                  <RequirePermission permissions={['weborders.view', 'weborders.manage']}>
                    <OnlineOrdersPage />
                  </RequirePermission>
                }
              />
              <Route
                path="/website-settings"
                element={
                  <RequireFeature feature="website">
                    <RequirePermission permissions={['website.settings']}>
                      <WebsiteSettingsPage />
                    </RequirePermission>
                  </RequireFeature>
                }
              />
              <Route
                path="/inventory"
                element={
                  <RequirePermission permissions={['inventory.view']}>
                    <InventoryPage />
                  </RequirePermission>
                }
              />
              <Route
                path="/customers"
                element={
                  <RequirePermission permissions={['customers.view', 'customers.manage']}>
                    <CustomersPage />
                  </RequirePermission>
                }
              />
              <Route
                path="/dues"
                element={
                  <RequirePermission permissions={['dues.view']}>
                    <DuesPage />
                  </RequirePermission>
                }
              />
              <Route
                path="/costing"
                element={
                  <RequireFeature feature="costing">
                    <RequirePermission permissions={['costing.view']}>
                      <CostingPage />
                    </RequirePermission>
                  </RequireFeature>
                }
              />
              <Route
                path="/expenses"
                element={
                  <RequireFeature feature="expenses">
                    <RequirePermission permissions={['expenses.view']}>
                      <ExpensesPage />
                    </RequirePermission>
                  </RequireFeature>
                }
              />
              <Route
                path="/payroll"
                element={
                  <RequireFeature feature="payroll">
                    <RequirePermission permissions={['payroll.view']}>
                      <PayrollPage />
                    </RequirePermission>
                  </RequireFeature>
                }
              />
              <Route
                path="/employees"
                element={
                  <RequirePermission permissions={['employees.view']}>
                    <EmployeesPage />
                  </RequirePermission>
                }
              />
              <Route
                path="/roles"
                element={
                  <RequirePermission permissions={['roles.view', 'roles.manage']}>
                    <RolesPage />
                  </RequirePermission>
                }
              />
              <Route
                path="/settings"
                element={
                  <RequirePermission permissions={['settings.manage']}>
                    <SettingsPage />
                  </RequirePermission>
                }
              />
              <Route
                path="/owner-profile"
                element={
                  ownerProfileAllowed ? (
                    <OwnerProfilePage />
                  ) : user?.isOwnerRole ? (
                    <FeatureNotAllowedPage />
                  ) : (
                    <Navigate to="/forbidden" replace />
                  )
                }
              />
              <Route
                path="/payments"
                element={
                  <RequirePermission permissions={['payments.view', 'payments.process']}>
                    <PaymentsPage />
                  </RequirePermission>
                }
              />
              <Route
                path="/analytics"
                element={
                  <RequirePermission permissions={['analytics.view']}>
                    <AnalyticsPage />
                  </RequirePermission>
                }
              />
              <Route path="/forbidden" element={<ForbiddenPage />} />
              <Route path="*" element={<Navigate to={firstPermittedRoute} replace />} />
            </Routes>
            </React.Suspense>
          </div>
        </main>
      </div>
    </div>
  );
};

export default App;
