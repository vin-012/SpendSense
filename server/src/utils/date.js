const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_ONLY_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

const BUDGET_DURATION_TYPES = [
  '1_day',
  '1_week',
  '10_days',
  '1_month',
  '2_months',
  '1_year',
  'custom',
];

const BUDGET_DURATION_LABELS = {
  '1_day': '1 day',
  '1_week': '1 week',
  '10_days': '10 days',
  '1_month': '1 month',
  '2_months': '2 months',
  '1_year': '1 year',
  custom: 'Custom',
};

/**
 * Strictly validates a calendar date string (YYYY-MM-DD), including leap years and month lengths.
 */
function isValidDateString(dateStr) {
  if (typeof dateStr !== 'string' || !DATE_ONLY_PATTERN.test(dateStr)) return false;
  const [year, month, day] = dateStr.split('-').map(Number);
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

/**
 * Parses a validated YYYY-MM-DD string into numeric calendar components without timezone shift.
 */
function parseDateOnly(dateStr) {
  if (!isValidDateString(dateStr)) return null;
  const [year, month, day] = dateStr.split('-').map(Number);
  return { year, month, day };
}

/**
 * Formats year/month/day integers into YYYY-MM-DD.
 */
function formatDateParts(year, month, day) {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Adds integer calendar days to a YYYY-MM-DD string safely (immune to DST 23h/25h days).
 */
function addDaysToDateString(dateStr, days) {
  const parts = parseDateOnly(dateStr);
  if (!parts || !Number.isInteger(days)) return null;
  const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days));
  return formatDateParts(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth() + 1,
    shifted.getUTCDate()
  );
}

/**
 * Returns the last calendar day (28-31) of the given 1-indexed month and year.
 */
function getDaysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Converts inclusive YYYY-MM-DD start and end dates into UTC query boundaries
 * [YYYY-MM-DDT00:00:00.000Z, YYYY-MM-DDT23:59:59.999Z].
 * Rejects invalid dates or inverted ranges (endDate < startDate).
 */
function toInclusiveRangeBounds(startDateStr, endDateStr) {
  if (!isValidDateString(startDateStr) || !isValidDateString(endDateStr)) {
    return null;
  }
  if (endDateStr < startDateStr) {
    return null;
  }
  const s = parseDateOnly(startDateStr);
  const e = parseDateOnly(endDateStr);
  return {
    startDate: startDateStr,
    endDate: endDateStr,
    start: new Date(Date.UTC(s.year, s.month - 1, s.day, 0, 0, 0, 0)),
    end: new Date(Date.UTC(e.year, e.month - 1, e.day, 23, 59, 59, 999)),
  };
}

/**
 * Computes inclusive YYYY-MM-DD ranges for presets anchored to the user's local calendar date.
 * Note: 'this_week' is a rolling 7-day period starting on anchorDate (inclusive: +6 days).
 */
function buildDateRangeFromAnchor(preset, anchorDateStr) {
  const parts = parseDateOnly(anchorDateStr);
  if (!parts) return null;

  if (preset === 'today') {
    return toInclusiveRangeBounds(anchorDateStr, anchorDateStr);
  }
  if (preset === 'this_week') {
    const endStr = addDaysToDateString(anchorDateStr, 6);
    return toInclusiveRangeBounds(anchorDateStr, endStr);
  }
  if (preset === 'this_month') {
    const startStr = formatDateParts(parts.year, parts.month, 1);
    const endStr = formatDateParts(parts.year, parts.month, getDaysInMonth(parts.year, parts.month));
    return toInclusiveRangeBounds(startStr, endStr);
  }
  if (preset === 'this_year') {
    const startStr = formatDateParts(parts.year, 1, 1);
    const endStr = formatDateParts(parts.year, 12, 31);
    return toInclusiveRangeBounds(startStr, endStr);
  }
  return null;
}

/**
 * Returns the current UTC month in YYYY-MM format.
 */
function getCurrentMonth() {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

/**
 * Validates a YYYY-MM month string.
 */
function isValidMonth(monthStr) {
  return typeof monthStr === 'string' && MONTH_PATTERN.test(monthStr);
}

/**
 * Given a YYYY-MM string, returns inclusive start Date and exclusive end Date in UTC.
 */
function getMonthDateRange(monthStr) {
  const safeMonth = isValidMonth(monthStr) ? monthStr : getCurrentMonth();
  const [yearStr, monthPart] = safeMonth.split('-');
  const year = Number(yearStr);
  const monthIndex = Number(monthPart) - 1;

  const start = new Date(Date.UTC(year, monthIndex, 1, 0, 0, 0, 0));
  const end = new Date(Date.UTC(year, monthIndex + 1, 1, 0, 0, 0, 0));

  return { month: safeMonth, start, end };
}

/**
 * Returns an array of the last `count` months (inclusive) ending at `endMonth`.
 */
function getRecentMonths(endMonth, count = 6) {
  const safeMonth = isValidMonth(endMonth) ? endMonth : getCurrentMonth();
  const [yearStr, monthPart] = safeMonth.split('-');
  const endYear = Number(yearStr);
  const endMonthIndex = Number(monthPart) - 1;

  const months = [];
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(endYear, endMonthIndex - i, 1));
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const label = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
    months.push({ key: `${y}-${m}`, label: `${label} ${String(y).slice(-2)}` });
  }
  return months;
}

/**
 * Adds integer calendar months to a YYYY-MM-DD string with month-end clamping.
 * Example: 2026-01-31 + 1 month -> 2026-02-28; 2024-01-31 + 1 month -> 2024-02-29.
 */
function addMonthsClamped(dateStr, months) {
  const parts = parseDateOnly(dateStr);
  if (!parts || !Number.isInteger(months)) return null;
  const totalMonths = parts.year * 12 + (parts.month - 1) + months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = (totalMonths % 12) + 1;
  const maxDay = getDaysInMonth(targetYear, targetMonth);
  const targetDay = Math.min(parts.day, maxDay);
  return formatDateParts(targetYear, targetMonth, targetDay);
}

/**
 * Returns the inclusive number of calendar days between two validated YYYY-MM-DD dates.
 */
function getInclusiveDayCount(startDateStr, endDateStr) {
  const s = parseDateOnly(startDateStr);
  const e = parseDateOnly(endDateStr);
  if (!s || !e || endDateStr < startDateStr) return null;
  const startUtc = Date.UTC(s.year, s.month - 1, s.day);
  const endUtc = Date.UTC(e.year, e.month - 1, e.day);
  return Math.round((endUtc - startUtc) / 86400000) + 1;
}

/**
 * Returns the inclusive { startDate, endDate } bounds (YYYY-MM-DD) for a YYYY-MM month string.
 */
function getMonthStringBounds(monthStr) {
  if (!isValidMonth(monthStr)) return null;
  const [year, month] = monthStr.split('-').map(Number);
  const lastDay = getDaysInMonth(year, month);
  return {
    startDate: formatDateParts(year, month, 1),
    endDate: formatDateParts(year, month, lastDay),
  };
}

/**
 * Returns true if two inclusive YYYY-MM-DD date ranges overlap by at least 1 day.
 */
function doDateRangesOverlap(startA, endA, startB, endB) {
  if (!startA || !endA || !startB || !endB) return false;
  return startA <= endB && endA >= startB;
}

/**
 * Computes inclusive { startDate, endDate } for the 7 approved budget duration types.
 * Uses pure YYYY-MM-DD calendar math and month-end clamping (minus 1 day for inclusive span).
 */
function computeBudgetEndDate(startDateStr, durationType, customEndDateStr = null) {
  if (!isValidDateString(startDateStr)) return null;
  if (!BUDGET_DURATION_TYPES.includes(durationType)) return null;

  if (durationType === '1_day') {
    return startDateStr;
  }
  if (durationType === '1_week') {
    return addDaysToDateString(startDateStr, 6);
  }
  if (durationType === '10_days') {
    return addDaysToDateString(startDateStr, 9);
  }
  if (durationType === '1_month') {
    const nextAnchor = addMonthsClamped(startDateStr, 1);
    return addDaysToDateString(nextAnchor, -1);
  }
  if (durationType === '2_months') {
    const nextAnchor = addMonthsClamped(startDateStr, 2);
    return addDaysToDateString(nextAnchor, -1);
  }
  if (durationType === '1_year') {
    const nextAnchor = addMonthsClamped(startDateStr, 12);
    return addDaysToDateString(nextAnchor, -1);
  }
  if (durationType === 'custom') {
    if (!isValidDateString(customEndDateStr) || customEndDateStr < startDateStr) {
      return null;
    }
    return customEndDateStr;
  }
  return null;
}

/**
 * Resolves a Budget document's inclusive date range in memory without modifying stored legacy docs.
 * Legacy monthly records (month only, missing startDate/endDate) resolve to their full calendar month.
 */
function resolveBudgetPeriod(budgetDoc) {
  if (!budgetDoc) return null;
  const hasStoredRange =
    isValidDateString(budgetDoc.startDate) &&
    isValidDateString(budgetDoc.endDate) &&
    budgetDoc.endDate >= budgetDoc.startDate;

  if (hasStoredRange) {
    const durationType = BUDGET_DURATION_TYPES.includes(budgetDoc.durationType)
      ? budgetDoc.durationType
      : 'custom';
    return {
      startDate: budgetDoc.startDate,
      endDate: budgetDoc.endDate,
      durationType,
      durationDays: getInclusiveDayCount(budgetDoc.startDate, budgetDoc.endDate),
      isLegacyMonthly: false,
    };
  }

  if (isValidMonth(budgetDoc.month)) {
    const bounds = getMonthStringBounds(budgetDoc.month);
    return {
      startDate: bounds.startDate,
      endDate: bounds.endDate,
      durationType: '1_month',
      durationDays: getInclusiveDayCount(bounds.startDate, bounds.endDate),
      isLegacyMonthly: true,
    };
  }

  return null;
}

module.exports = {
  BUDGET_DURATION_TYPES,
  BUDGET_DURATION_LABELS,
  getCurrentMonth,
  isValidMonth,
  getMonthDateRange,
  getRecentMonths,
  isValidDateString,
  parseDateOnly,
  formatDateParts,
  addDaysToDateString,
  addMonthsClamped,
  getDaysInMonth,
  getInclusiveDayCount,
  getMonthStringBounds,
  doDateRangesOverlap,
  computeBudgetEndDate,
  resolveBudgetPeriod,
  toInclusiveRangeBounds,
  buildDateRangeFromAnchor,
};
