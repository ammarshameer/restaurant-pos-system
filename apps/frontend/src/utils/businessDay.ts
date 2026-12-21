export type BusinessDateRange =
  | 'all'
  | 'today'
  | 'yesterday'
  | 'week'
  | '30d'
  | 'month'
  | 'periodic'
  | 'asOn'
  | 'custom';

export function toInputDateString(date: Date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate()
  ).padStart(2, '0')}`;
}

export function formatDisplayDate(inputDate?: string): string {
  if (!inputDate) return '';
  const parts = inputDate.split('-');
  if (parts.length !== 3) return inputDate;
  return `${parts[2]}-${parts[1]}-${parts[0]}`;
}

export function formatBusinessHourLabel(hour?: number | null): string {
  const h = Number.isInteger(Number(hour)) ? Math.max(0, Math.min(23, Number(hour))) : 0;
  if (h === 0) return '12:00 AM';
  if (h < 12) return `${h}:00 AM`;
  if (h === 12) return '12:00 PM';
  return `${h - 12}:00 PM`;
}

export const BUSINESS_DAY_HOUR_OPTIONS: Array<{ value: number; label: string }> = Array.from(
  { length: 24 },
  (_, h) => {
    const base = formatBusinessHourLabel(h);
    const note = h === 0 ? ' (Midnight — Standard)' : h === 4 || h === 5 ? ' (Late-night cutoff)' : '';
    return { value: h, label: `${base}${note}` };
  }
);

/**
 * Computes [start, end] Date bounds for a filter range respecting the business's
 * shift start hour (`businessDayStartHour`, 0..23).
 * Example: with start hour = 14 (2:00 PM):
 * - Today (on Dec 2 at 5:00 PM) = Dec 2 2:00 PM -> Dec 3 1:59:59.999 PM.
 * - Orders placed at 2:00 AM on Dec 2 belong to Dec 1's shift (Dec 1 2:00 PM -> Dec 2 1:59:59 PM).
 */
export function getBusinessDayRange(
  range: BusinessDateRange,
  selectedDate?: string,
  businessDayStartHour = 0,
  endDateStr?: string
): { start: Date; end: Date } | null {
  if (range === 'all') return null;

  const cutoff = Number.isInteger(Number(businessDayStartHour))
    ? Math.max(0, Math.min(23, Number(businessDayStartHour)))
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

  if (range === '30d') {
    const start = new Date(todayStart.getFullYear(), todayStart.getMonth(), todayStart.getDate() - 29, cutoff, 0, 0, 0);
    return { start, end: todayEnd };
  }

  if (range === 'periodic') {
    const parsedFrom = selectedDate ? new Date(`${selectedDate}T00:00:00`) : now;
    const parsedTo = endDateStr ? new Date(`${endDateStr}T00:00:00`) : parsedFrom;
    const dFrom = Number.isNaN(parsedFrom.getTime()) ? now : parsedFrom;
    const dTo = Number.isNaN(parsedTo.getTime()) ? dFrom : parsedTo;
    const [first, second] = dFrom.getTime() <= dTo.getTime() ? [dFrom, dTo] : [dTo, dFrom];
    const start = new Date(first.getFullYear(), first.getMonth(), first.getDate(), cutoff, 0, 0, 0);
    const end = new Date(second.getFullYear(), second.getMonth(), second.getDate() + 1, cutoff, 0, 0, 0);
    end.setMilliseconds(end.getMilliseconds() - 1);
    return { start, end };
  }

  if (range === 'asOn') {
    const parsed = selectedDate ? new Date(`${selectedDate}T00:00:00`) : now;
    const d = Number.isNaN(parsed.getTime()) ? now : parsed;
    const start = new Date(2000, 0, 1, 0, 0, 0, 0);
    const end = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, cutoff, 0, 0, 0);
    end.setMilliseconds(end.getMilliseconds() - 1);
    return { start, end };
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
