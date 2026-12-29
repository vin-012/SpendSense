const Transaction = require('../models/Transaction');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const {
  getCurrentMonth,
  getMonthStringBounds,
  getDaysInMonth,
  formatDateParts,
  addDaysToDateString,
  getInclusiveDayCount,
  toInclusiveRangeBounds,
  isValidMonth,
  isValidDateString,
} = require('../utils/date');
const { normalizeCurrencyCode, isSupportedCurrency } = require('../constants/currencies');
const { getLatestExchangeRates } = require('../services/exchangeRateService');
const { normalizeRecordCurrency, sumBucketsToTarget } = require('../utils/currencyMath');
const { toCsv } = require('../utils/csv');

function formatMonthShortLabel(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, 1));
  const label = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  return `${label} ${String(y).slice(-2)}`;
}

function listMonthsInRange(startDate, endDate) {
  const [sy, sm] = startDate.slice(0, 7).split('-').map(Number);
  const [ey, em] = endDate.slice(0, 7).split('-').map(Number);
  const months = [];
  let y = sy;
  let m = sm;
  let guard = 0;
  while ((y < ey || (y === ey && m <= em)) && guard < 120) {
    const key = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}`;
    months.push({ key, label: formatMonthShortLabel(key) });
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    guard += 1;
  }
  return months;
}

function resolveReportPeriod(query) {
  const periodType = ['monthly', 'quarterly', 'yearly', 'custom'].includes(query.periodType)
    ? query.periodType
    : 'monthly';

  let startDate;
  let endDate;
  let label;
  let prevStartDate;
  let prevEndDate;
  let prevLabel;

  if (periodType === 'monthly') {
    const month = isValidMonth(query.month) ? query.month : getCurrentMonth();
    const bounds = getMonthStringBounds(month);
    startDate = bounds.startDate;
    endDate = bounds.endDate;
    label = formatMonthShortLabel(month);

    const [y, m] = month.split('-').map(Number);
    const prevY = m === 1 ? y - 1 : y;
    const prevM = m === 1 ? 12 : m - 1;
    const prevMonth = `${String(prevY).padStart(4, '0')}-${String(prevM).padStart(2, '0')}`;
    const prevBounds = getMonthStringBounds(prevMonth);
    prevStartDate = prevBounds.startDate;
    prevEndDate = prevBounds.endDate;
    prevLabel = formatMonthShortLabel(prevMonth);
  } else if (periodType === 'quarterly') {
    const now = new Date();
    const year = Number.parseInt(query.year, 10) || now.getUTCFullYear();
    const quarter = Math.min(4, Math.max(1, Number.parseInt(query.quarter, 10) || Math.floor(now.getUTCMonth() / 3) + 1));
    const startMonth = (quarter - 1) * 3 + 1;
    const endMonth = startMonth + 2;
    startDate = formatDateParts(year, startMonth, 1);
    endDate = formatDateParts(year, endMonth, getDaysInMonth(year, endMonth));
    label = `Q${quarter} ${year}`;

    const prevQ = quarter === 1 ? 4 : quarter - 1;
    const prevY = quarter === 1 ? year - 1 : year;
    const pStartM = (prevQ - 1) * 3 + 1;
    const pEndM = pStartM + 2;
    prevStartDate = formatDateParts(prevY, pStartM, 1);
    prevEndDate = formatDateParts(prevY, pEndM, getDaysInMonth(prevY, pEndM));
    prevLabel = `Q${prevQ} ${prevY}`;
  } else if (periodType === 'yearly') {
    const year = Number.parseInt(query.year, 10) || new Date().getUTCFullYear();
    startDate = formatDateParts(year, 1, 1);
    endDate = formatDateParts(year, 12, 31);
    label = String(year);

    prevStartDate = formatDateParts(year - 1, 1, 1);
    prevEndDate = formatDateParts(year - 1, 12, 31);
    prevLabel = String(year - 1);
  } else {
    if (!isValidDateString(query.startDate) || !isValidDateString(query.endDate)) {
      throw new AppError('Valid startDate and endDate (YYYY-MM-DD) are required for custom reports.', 400);
    }
    if (query.endDate < query.startDate) {
      throw new AppError('endDate must be on or after startDate.', 400);
    }
    startDate = query.startDate;
    endDate = query.endDate;
    const span = getInclusiveDayCount(startDate, endDate);
    if (span > 1830) {
      throw new AppError('Custom report range cannot exceed 5 years.', 400);
    }
    label = `${startDate} to ${endDate}`;
    prevEndDate = addDaysToDateString(startDate, -1);
    prevStartDate = addDaysToDateString(prevEndDate, -(span - 1));
    prevLabel = `${prevStartDate} to ${prevEndDate}`;
  }

  return {
    period: {
      periodType,
      label,
      startDate,
      endDate,
      dayCount: getInclusiveDayCount(startDate, endDate),
    },
    previousPeriod: {
      label: prevLabel,
      startDate: prevStartDate,
      endDate: prevEndDate,
      dayCount: getInclusiveDayCount(prevStartDate, prevEndDate),
    },
  };
}

function resolveDisplayCurrency(req) {
  const requested = normalizeCurrencyCode(req.query.displayCurrency);
  if (isSupportedCurrency(requested)) return requested;
  const userCurrency = normalizeCurrencyCode(req.user?.currency);
  return isSupportedCurrency(userCurrency) ? userCurrency : null;
}

function calcDelta(currentVal, previousVal) {
  if (currentVal === null || previousVal === null) {
    return { delta: null, deltaPct: null };
  }
  const delta = currentVal - previousVal;
  const deltaPct =
    previousVal > 0 ? Math.round((delta / previousVal) * 1000) / 10 : null;
  return { delta: Math.round(delta * 100) / 100, deltaPct };
}

async function computeReportData(req) {
  const { period, previousPeriod } = resolveReportPeriod(req.query);
  const targetCurrency = resolveDisplayCurrency(req);

  const currBounds = toInclusiveRangeBounds(period.startDate, period.endDate);
  const prevBounds = toInclusiveRangeBounds(previousPeriod.startDate, previousPeriod.endDate);

  const [currRows, prevRows, rateInfo] = await Promise.all([
    Transaction.aggregate([
      {
        $match: {
          user: req.user._id,
          date: { $gte: currBounds.start, $lte: currBounds.end },
        },
      },
      {
        $group: {
          _id: {
            type: '$type',
            category: '$category',
            month: { $dateToString: { format: '%Y-%m', date: '$date', timezone: 'UTC' } },
            currency: { $ifNull: ['$currency', null] },
          },
          amount: { $sum: '$amount' },
          count: { $sum: 1 },
        },
      },
    ]),
    Transaction.aggregate([
      {
        $match: {
          user: req.user._id,
          date: { $gte: prevBounds.start, $lte: prevBounds.end },
        },
      },
      {
        $group: {
          _id: {
            type: '$type',
            category: '$category',
            currency: { $ifNull: ['$currency', null] },
          },
          amount: { $sum: '$amount' },
          count: { $sum: 1 },
        },
      },
    ]),
    getLatestExchangeRates(),
  ]);

  const normalizeRows = (rows) =>
    rows.map((r) => ({
      type: r._id.type,
      category: r._id.category,
      month: r._id.month || null,
      currency: normalizeRecordCurrency(r._id.currency),
      amount: Number(r.amount || 0),
      count: Number(r.count || 0),
    }));

  const currentBuckets = normalizeRows(currRows);
  const previousBuckets = normalizeRows(prevRows);

  const summarize = (buckets) => {
    const inc = sumBucketsToTarget(
      buckets.filter((b) => b.type === 'income'),
      targetCurrency,
      rateInfo
    );
    const exp = sumBucketsToTarget(
      buckets.filter((b) => b.type === 'expense'),
      targetCurrency,
      rateInfo
    );
    const unavailable = Boolean(inc.unavailable || exp.unavailable);
    const totalIncome = unavailable ? null : inc.total;
    const totalExpenses = unavailable ? null : exp.total;
    const netSavings = unavailable ? null : totalIncome - totalExpenses;
    const savingsRate =
      unavailable
        ? null
        : totalIncome > 0
          ? Math.round(((totalIncome - totalExpenses) / totalIncome) * 1000) / 10
          : 0;
    return {
      totalIncome: totalIncome === null ? null : Math.round(totalIncome * 100) / 100,
      totalExpenses: totalExpenses === null ? null : Math.round(totalExpenses * 100) / 100,
      netSavings: netSavings === null ? null : Math.round(netSavings * 100) / 100,
      savingsRate,
      transactionCount: buckets.reduce((s, b) => s + b.count, 0),
      conversionUnavailable: unavailable,
      usedStaleRates: Boolean(inc.usedStaleRates || exp.usedStaleRates),
      legacyCount: inc.excludedLegacyCount + exp.excludedLegacyCount,
      unsupportedCount: inc.excludedUnsupportedCount + exp.excludedUnsupportedCount,
    };
  };

  const summary = summarize(currentBuckets);
  const previousSummary = summarize(previousBuckets);

  const incDelta = calcDelta(summary.totalIncome, previousSummary.totalIncome);
  const expDelta = calcDelta(summary.totalExpenses, previousSummary.totalExpenses);
  const savDelta = calcDelta(summary.netSavings, previousSummary.netSavings);

  // Category-wise expense analysis with previous-period comparison
  const currCatMap = new Map();
  const prevCatMap = new Map();
  for (const b of currentBuckets) {
    if (b.type !== 'expense') continue;
    const list = currCatMap.get(b.category) || [];
    list.push(b);
    currCatMap.set(b.category, list);
  }
  for (const b of previousBuckets) {
    if (b.type !== 'expense') continue;
    const list = prevCatMap.get(b.category) || [];
    list.push(b);
    prevCatMap.set(b.category, list);
  }

  const allExpCats = new Set([...currCatMap.keys(), ...prevCatMap.keys()]);
  const rawCategories = [];
  let categoryUnavailable = false;
  for (const category of allExpCats) {
    const currSum = sumBucketsToTarget(currCatMap.get(category) || [], targetCurrency, rateInfo);
    const prevSum = sumBucketsToTarget(prevCatMap.get(category) || [], targetCurrency, rateInfo);
    if (currSum.unavailable || prevSum.unavailable) {
      categoryUnavailable = true;
      continue;
    }
    if (currSum.total === 0 && prevSum.total === 0) continue;
    const diff = calcDelta(currSum.total, prevSum.total);
    rawCategories.push({
      category,
      rawAmount: currSum.total,
      rawPreviousAmount: prevSum.total,
      count: currSum.convertedCount,
      changeAmount: diff.delta,
      changePct: diff.deltaPct,
    });
  }

  const totalCat = rawCategories.reduce((s, c) => s + c.rawAmount, 0);
  const categoryBreakdown = categoryUnavailable
    ? []
    : rawCategories
        .filter((c) => c.rawAmount > 0 || c.rawPreviousAmount > 0)
        .map((c) => ({
          category: c.category,
          amount: Math.round(c.rawAmount * 100) / 100,
          previousAmount: Math.round(c.rawPreviousAmount * 100) / 100,
          count: c.count,
          share: totalCat > 0 ? Math.round((c.rawAmount / totalCat) * 1000) / 10 : 0,
          changeAmount: c.changeAmount,
          changePct: c.changePct,
        }))
        .sort((a, b) => b.amount - a.amount);

  // Month-by-month trend across the selected report range
  const monthList = listMonthsInRange(period.startDate, period.endDate);
  const trendMap = new Map();
  for (const b of currentBuckets) {
    if (!b.month) continue;
    const key = `${b.month}:${b.type}`;
    const list = trendMap.get(key) || [];
    list.push(b);
    trendMap.set(key, list);
  }

  let trendUnavailable = false;
  const trend = monthList.map((m) => {
    const inc = sumBucketsToTarget(trendMap.get(`${m.key}:income`) || [], targetCurrency, rateInfo);
    const exp = sumBucketsToTarget(trendMap.get(`${m.key}:expense`) || [], targetCurrency, rateInfo);
    const unavailable = Boolean(inc.unavailable || exp.unavailable);
    if (unavailable) trendUnavailable = true;
    const income = unavailable ? null : Math.round(inc.total * 100) / 100;
    const expense = unavailable ? null : Math.round(exp.total * 100) / 100;
    return {
      month: m.key,
      label: m.label,
      income,
      expense,
      savings: unavailable ? null : Math.round((inc.total - exp.total) * 100) / 100,
    };
  });

  return {
    period,
    previousPeriod,
    summary: {
      totalIncome: summary.totalIncome,
      totalExpenses: summary.totalExpenses,
      netSavings: summary.netSavings,
      savingsRate: summary.savingsRate,
      transactionCount: summary.transactionCount,
      conversionUnavailable: summary.conversionUnavailable,
    },
    previousSummary: {
      totalIncome: previousSummary.totalIncome,
      totalExpenses: previousSummary.totalExpenses,
      netSavings: previousSummary.netSavings,
      savingsRate: previousSummary.savingsRate,
      transactionCount: previousSummary.transactionCount,
      conversionUnavailable: previousSummary.conversionUnavailable,
    },
    comparison: {
      incomeDelta: incDelta.delta,
      incomeDeltaPct: incDelta.deltaPct,
      expenseDelta: expDelta.delta,
      expenseDeltaPct: expDelta.deltaPct,
      savingsDelta: savDelta.delta,
    },
    categoryBreakdown,
    categoryUnavailable,
    topCategories: categoryBreakdown.filter((c) => c.amount > 0).slice(0, 5),
    trend,
    trendUnavailable,
    legacySummary: {
      currentTransactionCount: summary.legacyCount,
      previousTransactionCount: previousSummary.legacyCount,
      unsupportedTransactionCount: summary.unsupportedCount + previousSummary.unsupportedCount,
    },
    usedStaleRates: Boolean(summary.usedStaleRates || previousSummary.usedStaleRates),
    conversionMeta: {
      displayCurrency: targetCurrency,
      status: rateInfo.status,
      asOfDate: rateInfo.asOfDate,
      lastCheckedAt: rateInfo.lastCheckedAt,
      isStale: Boolean(rateInfo.isStale),
      available: Boolean(rateInfo.available),
    },
  };
}

const getReport = asyncHandler(async (req, res) => {
  const data = await computeReportData(req);
  res.json({ success: true, data });
});

const exportReportCsv = asyncHandler(async (req, res) => {
  const report = await computeReportData(req);
  const currency = report.conversionMeta.displayCurrency || 'UNSET';
  const rateDate = report.conversionMeta.asOfDate || '';
  const rateStatus = report.summary.conversionUnavailable
    ? 'unavailable'
    : report.usedStaleRates
      ? 'stale'
      : 'available';

  const fmt = (val) => (val === null || val === undefined ? '' : Number(val).toFixed(2));

  const rows = [
    {
      section: 'Summary',
      label: 'Total Income',
      current: fmt(report.summary.totalIncome),
      previous: fmt(report.previousSummary.totalIncome),
      delta: fmt(report.comparison.incomeDelta),
      share: '',
      currency,
      rateDate,
      status: rateStatus,
    },
    {
      section: 'Summary',
      label: 'Total Expenses',
      current: fmt(report.summary.totalExpenses),
      previous: fmt(report.previousSummary.totalExpenses),
      delta: fmt(report.comparison.expenseDelta),
      share: '',
      currency,
      rateDate,
      status: rateStatus,
    },
    {
      section: 'Summary',
      label: 'Net Savings',
      current: fmt(report.summary.netSavings),
      previous: fmt(report.previousSummary.netSavings),
      delta: fmt(report.comparison.savingsDelta),
      share: report.summary.savingsRate === null ? '' : `${report.summary.savingsRate}%`,
      currency,
      rateDate,
      status: rateStatus,
    },
    ...report.categoryBreakdown.map((cat) => ({
      section: 'Category',
      label: cat.category,
      current: fmt(cat.amount),
      previous: fmt(cat.previousAmount),
      delta: fmt(cat.changeAmount),
      share: `${cat.share}%`,
      currency,
      rateDate,
      status: rateStatus,
    })),
    ...report.trend.map((t) => ({
      section: 'Trend',
      label: t.label,
      current: fmt(t.expense),
      previous: fmt(t.income),
      delta: fmt(t.savings),
      share: '',
      currency,
      rateDate,
      status: report.trendUnavailable ? 'unavailable' : rateStatus,
    })),
  ];

  const csv = toCsv(rows, [
    { label: 'Section', key: 'section' },
    { label: 'Item', key: 'label' },
    { label: 'Current / Expense', key: 'current' },
    { label: 'Previous / Income', key: 'previous' },
    { label: 'Delta / Savings', key: 'delta' },
    { label: 'Share / Rate', key: 'share' },
    { label: 'Display Currency', key: 'currency' },
    { label: 'Rate Date', key: 'rateDate' },
    { label: 'Conversion Status', key: 'status' },
  ]);

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="spendsense-report-${report.period.startDate}-${report.period.endDate}.csv"`
  );
  res.status(200).send(csv);
});

module.exports = { getReport, exportReportCsv };
