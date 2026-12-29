import { normalizeCurrencyCode } from '../constants/currencies.js';

const DATE_ONLY_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export const BUDGET_DURATION_OPTIONS = [
  { value: '1_day', label: '1 day' },
  { value: '1_week', label: '1 week' },
  { value: '10_days', label: '10 days' },
  { value: '1_month', label: '1 month' },
  { value: '2_months', label: '2 months' },
  { value: '1_year', label: '1 year' },
  { value: 'custom', label: 'Custom date range' },
];

export const BUDGET_DURATION_LABELS = {
  '1_day': '1 day',
  '1_week': '1 week',
  '10_days': '10 days',
  '1_month': '1 month',
  '2_months': '2 months',
  '1_year': '1 year',
  custom: 'Custom',
};

/**
 * Validates a strict calendar YYYY-MM-DD date string (handles leap years and month lengths).
 */
export function isValidDateString(dateStr) {
  if (typeof dateStr !== 'string' || !DATE_ONLY_PATTERN.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d));
  return (
    probe.getUTCFullYear() === y &&
    probe.getUTCMonth() === m - 1 &&
    probe.getUTCDate() === d
  );
}

/**
 * Returns today's calendar date (YYYY-MM-DD) in the user's browser local timezone.
 */
export function getLocalDateString(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Adds integer calendar days to a YYYY-MM-DD string safely (immune to DST 23h/25h transitions).
 */
export function addDaysToDateString(dateStr, days) {
  if (!isValidDateString(dateStr) || !Number.isInteger(days)) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const shifted = new Date(Date.UTC(y, m - 1, d + days));
  const ny = shifted.getUTCFullYear();
  const nm = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const nd = String(shifted.getUTCDate()).padStart(2, '0');
  return `${ny}-${nm}-${nd}`;
}

/**
 * Returns inclusive { startDate, endDate } strings for quick filters anchored to browser local date.
 * 'this_week' is a rolling 7-day window starting today (today through today + 6 days inclusive).
 */
export function getDateRangeForPreset(preset, customStart = '', customEnd = '', now = new Date()) {
  const today = getLocalDateString(now);
  const [y, m] = today.split('-').map(Number);

  if (preset === 'today') {
    return { startDate: today, endDate: today };
  }
  if (preset === 'this_week') {
    return { startDate: today, endDate: addDaysToDateString(today, 6) };
  }
  if (preset === 'this_month') {
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return {
      startDate: `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-01`,
      endDate: `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
    };
  }
  if (preset === 'this_year') {
    return {
      startDate: `${String(y).padStart(4, '0')}-01-01`,
      endDate: `${String(y).padStart(4, '0')}-12-31`,
    };
  }
  if (preset === 'custom') {
    if (!isValidDateString(customStart) || !isValidDateString(customEnd) || customEnd < customStart) {
      return null;
    }
    return { startDate: customStart, endDate: customEnd };
  }
  return null;
}

export function getCurrentMonth() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

export function getTodayInputDate() {
  return getLocalDateString(new Date());
}

export function formatCurrency(amount, currency = 'USD') {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) {
    return '—';
  }
  const safeValue = Number(amount);
  const code = normalizeCurrencyCode(currency);
  if (!code) {
    return formatRawAmount(safeValue);
  }
  try {
    const locale = code === 'INR' ? 'en-IN' : 'en-US';
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(safeValue);
  } catch {
    return `${code} ${safeValue.toFixed(2)}`;
  }
}

/**
 * Formats a numeric amount without attaching any currency symbol (used for legacy records with unset currency).
 */
export function formatRawAmount(amount) {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) {
    return '—';
  }
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(amount));
}

/**
 * Formats a compact currency label for chart axes (e.g. ₹12k, $1.5k).
 */
export function formatCompactCurrency(amount, currency) {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) {
    return '';
  }
  const code = normalizeCurrencyCode(currency);
  if (!code) return String(Math.round(Number(amount)));
  try {
    const locale = code === 'INR' ? 'en-IN' : 'en-US';
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: code,
      notation: 'compact',
      maximumFractionDigits: 1,
    }).format(Number(amount));
  } catch {
    return `${code} ${Math.round(Number(amount))}`;
  }
}

/**
 * Formats a stored ISO timestamp/date value as a UTC calendar date.
 * Use formatDateOnly() for date-only YYYY-MM-DD strings and formatDateTimeLocal() for local timestamps.
 */
export function formatDate(dateValue) {
  if (!dateValue) return '—';
  const date = new Date(dateValue);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * Formats a YYYY-MM-DD calendar date string without timezone shifts.
 */
export function formatDateOnly(dateStr) {
  if (!isValidDateString(dateStr)) return '—';
  const [y, m, d] = dateStr.split('-').map(Number);
  const localCalendarDate = new Date(y, m - 1, d);
  return localCalendarDate.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/**
 * Formats an ISO timestamp in the user's browser local timezone (never hardcoded IST/UTC).
 */
export function formatDateTimeLocal(isoTimestamp) {
  if (!isoTimestamp) return '—';
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function formatMonthLabel(monthStr) {
  if (!monthStr || !/^\d{4}-\d{2}$/.test(monthStr)) return monthStr || '';
  const [y, m] = monthStr.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, 1));
  return date.toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * Adds integer calendar months to a YYYY-MM-DD string with month-end clamping.
 */
export function addMonthsClamped(dateStr, months) {
  if (!isValidDateString(dateStr) || !Number.isInteger(months)) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const totalMonths = y * 12 + (m - 1) + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  const maxDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  const targetDay = Math.min(d, maxDay);
  return `${String(targetYear).padStart(4, '0')}-${String(targetMonth).padStart(2, '0')}-${String(targetDay).padStart(2, '0')}`;
}

/**
 * Computes inclusive end date (YYYY-MM-DD) for the 7 approved budget duration types.
 */
export function computeBudgetEndDate(startDateStr, durationType, customEndDateStr = '') {
  if (!isValidDateString(startDateStr)) return '';
  if (durationType === '1_day') return startDateStr;
  if (durationType === '1_week') return addDaysToDateString(startDateStr, 6) || '';
  if (durationType === '10_days') return addDaysToDateString(startDateStr, 9) || '';
  if (durationType === '1_month') {
    const nextAnchor = addMonthsClamped(startDateStr, 1);
    return nextAnchor ? addDaysToDateString(nextAnchor, -1) || '' : '';
  }
  if (durationType === '2_months') {
    const nextAnchor = addMonthsClamped(startDateStr, 2);
    return nextAnchor ? addDaysToDateString(nextAnchor, -1) || '' : '';
  }
  if (durationType === '1_year') {
    const nextAnchor = addMonthsClamped(startDateStr, 12);
    return nextAnchor ? addDaysToDateString(nextAnchor, -1) || '' : '';
  }
  if (durationType === 'custom') {
    if (!isValidDateString(customEndDateStr) || customEndDateStr < startDateStr) return '';
    return customEndDateStr;
  }
  return '';
}

export function getInclusiveDayCount(startDateStr, endDateStr) {
  if (!isValidDateString(startDateStr) || !isValidDateString(endDateStr) || endDateStr < startDateStr) {
    return null;
  }
  const [sy, sm, sd] = startDateStr.split('-').map(Number);
  const [ey, em, ed] = endDateStr.split('-').map(Number);
  return Math.round((Date.UTC(ey, em - 1, ed) - Date.UTC(sy, sm - 1, sd)) / 86400000) + 1;
}

export function formatBudgetRangeLabel(startDateStr, endDateStr) {
  if (!isValidDateString(startDateStr)) return '—';
  if (!isValidDateString(endDateStr) || startDateStr === endDateStr) {
    return formatDateOnly(startDateStr);
  }
  return `${formatDateOnly(startDateStr)} – ${formatDateOnly(endDateStr)}`;
}

export function shiftMonth(monthStr, offset) {
  const [y, m] = monthStr.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + offset, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
