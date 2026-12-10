import { getPrintAgentConfig } from '../print/printClient';
import type { OutboxInvoice } from './db';

const AGENT_TIMEOUT = 2000;

async function agentFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const { url, token } = getPrintAgentConfig();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), AGENT_TIMEOUT);
  try {
    return await fetch(`${url}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        'X-Print-Token': token,
        ...(init.headers || {}),
      },
      signal: controller.signal,
    });
  } finally {
    window.clearTimeout(timer);
  }
}

export async function isAgentAvailable(): Promise<boolean> {
  try {
    const { url } = getPrintAgentConfig();
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 1200);
    const res = await fetch(`${url}/health`, { signal: controller.signal, cache: 'no-store' }).finally(() => window.clearTimeout(timer));
    if (!res.ok) return false;
    const data = await res.json().catch(() => null);
    return data?.success === true && data?.app === 'local-print-agent';
  } catch {
    return false;
  }
}

export async function agentListOutbox(restaurantId?: string): Promise<OutboxInvoice[]> {
  const q = restaurantId ? `?restaurantId=${encodeURIComponent(restaurantId)}` : '';
  const res = await agentFetch(`/offline/outbox${q}`, { method: 'GET' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) throw new Error(data?.error || 'agent outbox unavailable');
  return (data.items || []) as OutboxInvoice[];
}

export async function agentQueueInvoice(entry: OutboxInvoice): Promise<void> {
  const res = await agentFetch('/offline/outbox', { method: 'POST', body: JSON.stringify(entry) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) throw new Error(data?.error || 'agent outbox write failed');
}

export async function agentGetOutboxEntry(clientRef: string, restaurantId?: string): Promise<OutboxInvoice | undefined> {
  const items = await agentListOutbox(restaurantId);
  return items.find((i) => i.clientRef === clientRef);
}

export async function agentUpdateOutbox(clientRef: string, changes: Partial<OutboxInvoice>): Promise<void> {
  const res = await agentFetch('/offline/outbox', { method: 'PATCH', body: JSON.stringify({ clientRef, changes }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) throw new Error(data?.error || 'agent outbox update failed');
}

export async function agentRemoveOutbox(clientRef: string): Promise<void> {
  const res = await agentFetch(`/offline/outbox?clientRef=${encodeURIComponent(clientRef)}`, { method: 'DELETE' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) throw new Error(data?.error || 'agent outbox delete failed');
}

export async function agentCountOutbox(restaurantId?: string): Promise<number> {
  const items = await agentListOutbox(restaurantId);
  return items.length;
}

export async function agentSyncNow(config?: { backendUrl?: string; restaurantId?: string; syncToken?: string }): Promise<{ synced: number; remaining: number; failed?: string }> {
  const res = await agentFetch('/offline/outbox/sync', { method: 'POST', body: JSON.stringify(config || {}) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) throw new Error(data?.error || 'agent sync failed');
  return data.result || { synced: 0, remaining: 0 };
}
