export type BusinessDateRange = 'all' | 'today' | 'yesterday' | 'week' | 'month' | 'custom';

export const BUSINESS_DAY_HOUR_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: '12:00 AM (Midnight — Standard)' },
  { value: 1, label: '1:00 AM' },
  { value: 2, label: '2:00 AM' },
  { value: 3, label: '3:00 AM' },
  { value: 4, label: '4:00 AM (Late-night shift)' },
  { value: 5, label: '5:00 AM (Late-night shift)' },
  { value: 6, label: '6:00 AM' },
  { value: 7, label: '7:00 AM' },
  { value: 8, label: '8:00 AM' },
  { value: 9, label: '9:00 AM' },
  { value: 10, label: '10:00 AM' },
  { value: 11, label: '11:00 AM' },
  { value: 12, label: '12:00 PM (Noon)' },
];

export function formatBusinessHourLabel(hour?: number | null): string {
  const h = Number.isInteger(Number(hour)) ? Math.max(0, Math.min(12, Number(hour))) : 0;
  if (h === 0) return '12:00 AM';
  if (h === 12) return '12:00 PM';
  return `${h}:00 AM`;
}

/**
 * Computes [start, end] Date bounds for a filter range respecting the business's
 * late-night shift cutoff hour (`businessDayStartHour`, 0..12).
 * Example: with cutoff = 5 (5:00 AM), orders placed at 1:30 AM on Dec 2 belong
 * to Dec 1's business day (Dec 1 05:00 -> Dec 2 04:59:59.999).
 */
export function getBusinessDayRange(
  range: BusinessDateRange,
  selectedDate?: string,
  businessDayStartHour = 0
): { start: Date; end: Date } | null {
  if (range === 'all') return null;

  const cutoff = Number.isInteger(Number(businessDayStartHour))
    ? Math.max(0, Math.min(12, Number(businessDayStartHour)))
    : 0;

  const now = new Date();
  const baseDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), cutoff, 0, 0, 0);
  if (cutoff > 0 && now.getHours() < cutoff) {
    baseDate.setDate(baseDate.getDate() - 1);
  }

  const todayStart = new Date(baseDate.getTime());
  const todayEnd = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + 1, cutoff, 0, 0, 0);
  todayEnd.setMilliseconds(todayEnd.getMilliseconds() - 1);

  if (range === 'today') {
    return { start: todayStart, end: todayEnd };
  }

  if (range === 'yesterday') {
    const start = new Date(todayStart.getFullYear(), todayStart.getMonth(), todayStart.getDate() - 1, cutoff, 0, 0, 0);
    const end = new Date(todayStart.getTime() - 1);
    return { start, end };
  }

  if (range === 'week') {
    const start = new Date(todayStart.getFullYear(), todayStart.getMonth(), todayStart.getDate() - 6, cutoff, 0, 0, 0);
    return { start, end: todayEnd };
  }

  if (range === 'custom') {
    const parsed = selectedDate ? new Date(`${selectedDate}T00:00:00`) : now;
    const d = Number.isNaN(parsed.getTime()) ? now : parsed;
    const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), cutoff, 0, 0, 0);
    const end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, cutoff, 0, 0, 0);
    end.setMilliseconds(end.getMilliseconds() - 1);
    return { start, end };
  }

  // 'month'
  const start = new Date(todayStart.getFullYear(), todayStart.getMonth(), 1, cutoff, 0, 0, 0);
  return { start, end: todayEnd };
}

