const Transaction = require('../models/Transaction');
const Budget = require('../models/Budget');
const asyncHandler = require('../utils/asyncHandler');
const {
  getMonthDateRange,
  getMonthStringBounds,
  getRecentMonths,
  doDateRangesOverlap,
  getInclusiveDayCount,
  getCurrentMonth,
} = require('../utils/date');
const { attachResolvedPeriod, aggregateSpendingByBudget } = require('../utils/budget');
const { normalizeCurrencyCode, isSupportedCurrency } = require('../constants/currencies');
const { getLatestExchangeRates } = require('../services/exchangeRateService');
const {
  normalizeRecordCurrency,
  sumBucketsToTarget,
  convertSingleValue,
} = require('../utils/currencyMath');

function fmtMoney(amount, currency) {
  if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) return '—';
  const locale = currency === 'INR' ? 'en-IN' : 'en-US';
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Number(amount));
  } catch {
    return `${currency} ${Number(amount).toFixed(2)}`;
  }
}

function getUtcTodayDateString() {
  const now = new Date();
  return `${String(now.getUTCFullYear()).padStart(4, '0')}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`;
}

const getInsights = asyncHandler(async (req, res) => {
  const month = req.query.month || getCurrentMonth();
  const { start, end } = getMonthDateRange(month);
  const monthBounds = getMonthStringBounds(month);
  const recentMonths = getRecentMonths(month, 4); // 3 trailing months + selected month
  const historyStart = getMonthDateRange(recentMonths[0].key).start;
  const previousMonthKey = recentMonths[recentMonths.length - 2]?.key;

  const requestedDisplay = normalizeCurrencyCode(req.query.displayCurrency);
  const userCurrency = normalizeCurrencyCode(req.user?.currency);
  const targetCurrency = isSupportedCurrency(requestedDisplay)
    ? requestedDisplay
    : isSupportedCurrency(userCurrency)
      ? userCurrency
      : null;

  const [historyAgg, allBudgets, rateInfo] = await Promise.all([
    Transaction.aggregate([
      {
        $match: {
          user: req.user._id,
          date: { $gte: historyStart, $lt: end },
        },
      },
      {
        $group: {
          _id: {
            month: { $dateToString: { format: '%Y-%m', date: '$date', timezone: 'UTC' } },
            type: '$type',
            category: '$category',
            currency: { $ifNull: ['$currency', null] },
          },
          amount: { $sum: '$amount' },
          count: { $sum: 1 },
        },
      },
    ]),
    Budget.find({ user: req.user._id }).lean(),
    getLatestExchangeRates(),
  ]);

  const overlappingBudgets = allBudgets
    .map(attachResolvedPeriod)
    .filter(
      (b) =>
        b &&
        doDateRangesOverlap(b.startDate, b.endDate, monthBounds.startDate, monthBounds.endDate)
    );
  const spendingByBudgetId = await aggregateSpendingByBudget(req.user._id, overlappingBudgets);

  const normalizedRows = historyAgg.map((r) => ({
    month: r._id.month,
    type: r._id.type,
    category: r._id.category,
    currency: normalizeRecordCurrency(r._id.currency),
    amount: Number(r.amount || 0),
    count: Number(r.count || 0),
  }));

  const currentRows = normalizedRows.filter((r) => r.month === month);
  const priorMonthRows = normalizedRows.filter((r) => r.month === previousMonthKey);
  const trailingRows = normalizedRows.filter((r) => r.month !== month);

  const legacyTransactionCount = currentRows
    .filter((r) => !r.currency)
    .reduce((s, r) => s + r.count, 0);
  const unsupportedTransactionCount = currentRows
    .filter((r) => r.currency && !isSupportedCurrency(r.currency))
    .reduce((s, r) => s + r.count, 0);
  const legacyBudgetCount = overlappingBudgets.filter((b) => !b.currency).length;

  const currIncomeSum = sumBucketsToTarget(
    currentRows.filter((r) => r.type === 'income'),
    targetCurrency,
    rateInfo
  );
  const currExpenseSum = sumBucketsToTarget(
    currentRows.filter((r) => r.type === 'expense'),
    targetCurrency,
    rateInfo
  );

  const conversionUnavailable = Boolean(currIncomeSum.unavailable || currExpenseSum.unavailable);
  const usedStaleRates = Boolean(currIncomeSum.usedStaleRates || currExpenseSum.usedStaleRates);

  const priorMonthsWithExpenses = new Set(
    trailingRows
      .filter((r) => r.type === 'expense' && r.currency && isSupportedCurrency(r.currency))
      .map((r) => r.month)
  );
  const insufficientHistory = priorMonthsWithExpenses.size < 2;

  const insights = [];
  const todayStr = getUtcTodayDateString();

  // 1. Monthly Financial Summary
  if (!conversionUnavailable && (currIncomeSum.total > 0 || currExpenseSum.total > 0)) {
    const net = currIncomeSum.total - currExpenseSum.total;
    const rate =
      currIncomeSum.total > 0
        ? Math.round((net / currIncomeSum.total) * 1000) / 10
        : null;
    insights.push({
      id: `summary-${month}`,
      type: 'summary',
      severity: net < 0 ? 'warning' : 'info',
      title: net >= 0 ? 'Monthly surplus summary' : 'Monthly deficit summary',
      message:
        net >= 0
          ? `You have saved ${fmtMoney(net, targetCurrency)}${rate !== null ? ` (${rate}% savings rate)` : ''} in ${month}.`
          : `Expenses exceed income by ${fmtMoney(Math.abs(net), targetCurrency)} in ${month}.`,
      reason: `Calculated from ${fmtMoney(currIncomeSum.total, targetCurrency)} income minus ${fmtMoney(currExpenseSum.total, targetCurrency)} expenses in ${month}.`,
      metric: rate !== null ? `${rate}%` : fmtMoney(net, targetCurrency),
    });
  }

  // 2. Budget utilisation warnings, overspending warnings & end-of-period pace estimates
  for (const budget of overlappingBudgets) {
    if (!budget.currency || !isSupportedCurrency(budget.currency)) continue;
    const spentBuckets = spendingByBudgetId.get(String(budget._id)) || [];
    const spentInBudgetCurr = sumBucketsToTarget(spentBuckets, budget.currency, rateInfo);
    if (spentInBudgetCurr.unavailable) continue;

    const spent = spentInBudgetCurr.total;
    const limit = budget.limitAmount;
    const pct = limit > 0 ? Math.round((spent / limit) * 1000) / 10 : 0;

    if (pct >= 100) {
      const over = spent - limit;
      insights.push({
        id: `budget-over-${budget._id}`,
        type: 'budget_exceeded',
        severity: 'critical',
        category: budget.category,
        period: `${budget.startDate} to ${budget.endDate}`,
        title: `${budget.category} budget exceeded`,
        message: `${budget.category} spending reached ${fmtMoney(spent, budget.currency)} (${pct}%), ${fmtMoney(over, budget.currency)} over your ${fmtMoney(limit, budget.currency)} limit.`,
        reason: `Measured across the budget's full inclusive window (${budget.startDate} to ${budget.endDate}).`,
        metric: `${pct}%`,
      });
    } else if (pct >= 80) {
      insights.push({
        id: `budget-warn-${budget._id}`,
        type: 'budget_warning',
        severity: 'warning',
        category: budget.category,
        period: `${budget.startDate} to ${budget.endDate}`,
        title: `${budget.category} budget nearing limit`,
        message: `${budget.category} has used ${pct}% (${fmtMoney(spent, budget.currency)} of ${fmtMoney(limit, budget.currency)}).`,
        reason: `Triggered because utilization is at or above the 80% warning threshold for ${budget.startDate} to ${budget.endDate}.`,
        metric: `${pct}%`,
      });
    } else if (
      spent > 0 &&
      todayStr >= budget.startDate &&
      todayStr < budget.endDate
    ) {
      const elapsedDays = getInclusiveDayCount(budget.startDate, todayStr);
      const totalDays = budget.durationDays || getInclusiveDayCount(budget.startDate, budget.endDate);
      if (elapsedDays >= 3 && totalDays > elapsedDays) {
        const projected = (spent / elapsedDays) * totalDays;
        if (projected > limit * 1.05) {
          const projectedPct = Math.round((projected / limit) * 1000) / 10;
          insights.push({
            id: `budget-pace-${budget._id}`,
            type: 'overspend_projection',
            severity: 'warning',
            category: budget.category,
            period: `${budget.startDate} to ${budget.endDate}`,
            title: `${budget.category} on pace to exceed budget`,
            message: `At your current daily pace, ${budget.category} is projected to reach ${fmtMoney(projected, budget.currency)} (${projectedPct}% of your ${fmtMoney(limit, budget.currency)} limit).`,
            reason: `Linear pace estimate using ${elapsedDays} elapsed days out of ${totalDays} total days (${fmtMoney(spent / elapsedDays, budget.currency)}/day).`,
            metric: `${projectedPct}%`,
          });
        }
      }
    }
  }

  // 3. Unusual spending & increasing expense category detection (only when conversion works)
  if (!conversionUnavailable) {
    const currByCat = new Map();
    const priorByCat = new Map();
    const trailingByCatMonth = new Map();

    for (const r of currentRows) {
      if (r.type !== 'expense') continue;
      const list = currByCat.get(r.category) || [];
      list.push(r);
      currByCat.set(r.category, list);
    }
    for (const r of priorMonthRows) {
      if (r.type !== 'expense') continue;
      const list = priorByCat.get(r.category) || [];
      list.push(r);
      priorByCat.set(r.category, list);
    }
    for (const r of trailingRows) {
      if (r.type !== 'expense') continue;
      const key = `${r.category}:${r.month}`;
      const list = trailingByCatMonth.get(key) || [];
      list.push(r);
      trailingByCatMonth.set(key, list);
    }

    let highestCat = null;
    for (const [category, buckets] of currByCat.entries()) {
      const currSum = sumBucketsToTarget(buckets, targetCurrency, rateInfo);
      if (currSum.unavailable || currSum.total <= 0) continue;

      if (!highestCat || currSum.total > highestCat.amount) {
        highestCat = { category, amount: currSum.total };
      }

      // Increasing category month-over-month (only if previous month had spending in this category)
      const prevBuckets = priorByCat.get(category) || [];
      if (prevBuckets.length > 0) {
        const prevSum = sumBucketsToTarget(prevBuckets, targetCurrency, rateInfo);
        if (!prevSum.unavailable && prevSum.total > 0) {
          const pctIncrease = ((currSum.total - prevSum.total) / prevSum.total) * 100;
          if (pctIncrease >= 20) {
            const roundedPct = Math.round(pctIncrease * 10) / 10;
            insights.push({
              id: `trend-up-${category}-${month}`,
              type: 'increasing_category',
              severity: 'warning',
              category,
              title: `${category} spending increased`,
              message: `${category} is up ${roundedPct}% compared to ${previousMonthKey} (${fmtMoney(currSum.total, targetCurrency)} vs ${fmtMoney(prevSum.total, targetCurrency)}).`,
              reason: `Triggered when a category rises by 20% or more versus the previous month.`,
              metric: `+${roundedPct}%`,
            });
          }
        }
      }

      // Unusual spending detection vs trailing 3-month average (requires >= 2 prior months)
      if (!insufficientHistory) {
        const monthlyTotals = [];
        for (const m of recentMonths.slice(0, -1)) {
          const mBuckets = trailingByCatMonth.get(`${category}:${m.key}`) || [];
          if (mBuckets.length === 0) continue;
          const mSum = sumBucketsToTarget(mBuckets, targetCurrency, rateInfo);
          if (!mSum.unavailable && mSum.total > 0) {
            monthlyTotals.push(mSum.total);
          }
        }
        if (monthlyTotals.length >= 2) {
          const avg = monthlyTotals.reduce((a, b) => a + b, 0) / monthlyTotals.length;
          if (currSum.total >= avg * 1.5) {
            const multiple = Math.round((currSum.total / avg) * 10) / 10;
            insights.push({
              id: `unusual-${category}-${month}`,
              type: 'unusual_spending',
              severity: 'critical',
              category,
              title: `Unusual spending in ${category}`,
              message: `${category} spending (${fmtMoney(currSum.total, targetCurrency)}) is ${multiple}x your recent monthly average (${fmtMoney(avg, targetCurrency)}).`,
              reason: `Compared against ${monthlyTotals.length} prior months with recorded ${category} expenses (threshold: >= 1.5x average).`,
              metric: `${multiple}x`,
            });
          }
        }
      }
    }

    // 4. Saving suggestion based on actual highest-spending category
    if (highestCat && highestCat.amount > 0) {
      const potentialSavings = highestCat.amount * 0.1;
      const share =
        currExpenseSum.total > 0
          ? Math.round((highestCat.amount / currExpenseSum.total) * 1000) / 10
          : 0;
      insights.push({
        id: `save-suggestion-${highestCat.category}-${month}`,
        type: 'saving_suggestion',
        severity: 'tip',
        category: highestCat.category,
        title: `Saving opportunity in ${highestCat.category}`,
        message: `${highestCat.category} is your largest expense (${share}% of spending at ${fmtMoney(highestCat.amount, targetCurrency)}). Trimming it by 10% would save about ${fmtMoney(potentialSavings, targetCurrency)} this period.`,
        reason: `Based on actual converted spending distribution for ${month}.`,
        metric: fmtMoney(potentialSavings, targetCurrency),
      });
    }
  }

  // Sort critical -> warning -> info -> tip
  const severityOrder = { critical: 0, warning: 1, info: 2, tip: 3 };
  insights.sort((a, b) => (severityOrder[a.severity] ?? 9) - (severityOrder[b.severity] ?? 9));

  res.json({
    success: true,
    data: {
      month,
      insufficientHistory,
      priorMonthsEvaluated: priorMonthsWithExpenses.size,
      insights,
      legacySummary: {
        transactionCount: legacyTransactionCount,
        unsupportedTransactionCount,
        budgetCount: legacyBudgetCount,
      },
      conversionUnavailable,
      usedStaleRates,
      conversionMeta: {
        displayCurrency: targetCurrency,
        status: rateInfo.status,
        asOfDate: rateInfo.asOfDate,
        lastCheckedAt: rateInfo.lastCheckedAt,
        isStale: Boolean(rateInfo.isStale),
        available: Boolean(rateInfo.available),
      },
    },
  });
});

module.exports = { getInsights };
