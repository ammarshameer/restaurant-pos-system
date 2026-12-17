import React from 'react';
import ReactDOM from 'react-dom/client';
import { Provider } from 'react-redux';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import * as Sentry from '@sentry/react';
import { store } from './store/store';
import App from './App';
import NoInternetBanner from './components/NoInternetBanner';
import './index.css';

if (import.meta.env.VITE_SENTRY_DSN) {
  Sentry.init({
    dsn: import.meta.env.VITE_SENTRY_DSN,
    environment: import.meta.env.MODE,
    // Do not attach personal data (emails, phones, form values) to events.
    sendDefaultPii: false,
  });
}

// Register the POS app-shell worker (public/sw.js, cache pos-shell-v3). It
// only caches the static shell so the POS can boot offline; API responses are
// never cached there — offline menu data lives in IndexedDB instead. The new
// worker's activate step deletes every older cache, which also cleans up
// after the retired v1 stub this replaces.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .register('/sw.js')
      .then(async (reg) => {
        // Best-effort: ask Chromium to replay our outbox flush when connectivity
        // returns even if the page was closed. (Not supported on all browsers.)
        try {
          const syncManager = (reg as any).sync;
          if (syncManager?.register) {
            await syncManager.register('offline-outbox-sync');
          }
        } catch {
          // Background Sync is optional; in-app sync remains the primary path.
        }
      })
      .catch(() => undefined);
  });
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
      // Treat data as fresh for a minute so navigating away and back does
      // not refetch everything from the server on every visit. Queries that
      // need fresher or staler data set their own staleTime.
      staleTime: 60_000,
    },
  },
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Provider store={store}>
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <NoInternetBanner />
          <App />
        </BrowserRouter>
      </QueryClientProvider>
    </Provider>
  </React.StrictMode>
);
