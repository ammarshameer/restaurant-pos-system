import React, { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useOnlineStatus } from '../lib/connectivity';
import { getCurrentRestaurantId } from '../lib/session';
import { getPermitEvaluation } from '../lib/offline/permit';

/**
 * Connectivity guard for screens that cannot work offline.
 *
 * The POS (/pos) and Sale Invoices (/invoices) are the exception: when the
 * business holds a valid offline permit they keep selling from the local
 * menu snapshot and queue invoices in the outbox, so neither this banner
 * nor the `no-internet` body class may interfere there — the class makes
 * index.css dim every .btn-primary button and swallow its clicks, which
 * would block the menu Add buttons and Pay Cash even though the offline
 * checkout path is ready to run. Those screens show their own offline
 * status strip (menu snapshot time + permit expiry) instead.
 *
 * Everywhere else — and on those two screens without a valid permit — the
 * banner and the write guard stay in force: requests that were already sent
 * are retried by the API client with their idempotency key, so nothing is
 * saved twice and no failed write is silently dropped.
 */
const OFFLINE_CAPABLE_ROUTES = ['/pos', '/invoices', '/sale-invoices'];

export const NoInternetBanner: React.FC = () => {
  const online = useOnlineStatus();
  const { pathname } = useLocation();
  const [permitAllowed, setPermitAllowed] = useState(false);

  const offlineCapableRoute = OFFLINE_CAPABLE_ROUTES.includes(pathname);

  // Re-evaluate the stored permit whenever it could change: route change,
  // connectivity change, and once a minute (a permit can expire while the
  // terminal sits offline).
  useEffect(() => {
    if (online || !offlineCapableRoute) {
      setPermitAllowed(false);
      return;
    }
    let cancelled = false;
    const evaluate = async () => {
      const restaurantId = getCurrentRestaurantId();
      if (!restaurantId) {
        if (!cancelled) setPermitAllowed(false);
        return;
      }
      const evaluation = await getPermitEvaluation(restaurantId).catch(() => null);
      if (!cancelled) setPermitAllowed(Boolean(evaluation?.allowed));
    };
    void evaluate();
    const timer = window.setInterval(evaluate, 60_000);
    const onRevoked = () => void evaluate();
    window.addEventListener('offline-permit-revoked', onRevoked);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('offline-permit-revoked', onRevoked);
    };
  }, [online, offlineCapableRoute]);

  const guardActive = !online && !permitAllowed;

  useEffect(() => {
    document.body.classList.toggle('no-internet', guardActive);
    return () => document.body.classList.remove('no-internet');
  }, [guardActive]);

  if (!guardActive) return null;

  return (
    <div className="no-internet-banner" role="alert">
      ⚠️ No internet connection. Saving is disabled until you are back online.
    </div>
  );
};

export default NoInternetBanner;
