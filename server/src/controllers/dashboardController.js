const Transaction = require('../models/Transaction');
const Budget = require('../models/Budget');
const asyncHandler = require('../utils/asyncHandler');
const {
  getMonthDateRange,
  getMonthStringBounds,
  doDateRangesOverlap,
  getRecentMonths,
} = require('../utils/date');
const {
  computeBudgetStatus,
  attachResolvedPeriod,
  aggregateSpendingByBudget,
} = require('../utils/budget');
const { normalizeCurrencyCode, isSupportedCurrency } = require('../constants/currencies');
const { getLatestExchangeRates } = require('../services/exchangeRateService');
const {
  normalizeRecordCurrency,
  serializeWithCurrency,
  sumBucketsToTarget,
  convertSingleValue,
} = require('../utils/currencyMath');

const getDashboardSummary = asyncHandler(async (req, res) => {
  const { month, start, end } = getMonthDateRange(req.query.month);
  const monthBounds = getMonthStringBounds(month);
  const recentMonths = getRecentMonths(month, 6);
  const trendStart = getMonthDateRange(recentMonths[0].key).start;

  const requestedDisplay = normalizeCurrencyCode(req.query.displayCurrency);
  const userCurrency = normalizeCurrencyCode(req.user?.currency);
  const targetCurrency = isSupportedCurrency(requestedDisplay)
    ? requestedDisplay
    : isSupportedCurrency(userCurrency)
      ? userCurrency
      : null;

  const [totalsAgg, categoryAgg, trendAgg, recentTransactions, allBudgets, rateInfo] =
    await Promise.all([
      Transaction.aggregate([
        {
          $match: {
            user: req.user._id,
            date: { $gte: start, $lt: end },
          },
        },
        {
          $group: {
            _id: {
              type: '$type',
              currency: { $ifNull: ['$currency', null] },
            },
            total: { $sum: '$amount' },
            count: { $sum: 1 },
          },
        },
      ]),
      Transaction.aggregate([
        {
          $match: {
            user: req.user._id,
            type: 'expense',
            date: { $gte: start, $lt: end },
          },
        },
        {
          $group: {
            _id: {
              category: '$category',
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
            date: { $gte: trendStart, $lt: end },
          },
        },
        {
          $group: {
            _id: {
              month: { $dateToString: { format: '%Y-%m', date: '$date' } },
              type: '$type',
              currency: { $ifNull: ['$currency', null] },
            },
            total: { $sum: '$amount' },
            count: { $sum: 1 },
          },
        },
      ]),
      Transaction.find({ user: req.user._id, date: { $gte: start, $lt: end } })
        .sort({ date: -1, createdAt: -1 })
        .limit(6)
        .lean(),
      Budget.find({ user: req.user._id }).lean(),
      getLatestExchangeRates(),
    ]);

  // Include every budget whose resolved inclusive date range overlaps the selected dashboard month,
  // and calculate its spending across its OWN complete inclusive date range.
  const overlappingBudgets = allBudgets
    .map(attachResolvedPeriod)
    .filter(
      (b) =>
        b &&
        doDateRangesOverlap(b.startDate, b.endDate, monthBounds.startDate, monthBounds.endDate)
    );

  const spendingByBudgetId = await aggregateSpendingByBudget(req.user._id, overlappingBudgets);

  const totalsByCurrency = totalsAgg.map((row) => ({
    type: row._id.type,
    currency: normalizeRecordCurrency(row._id.currency),
    total: row.total,
    count: row.count,
  }));

  const categoryByCurrency = categoryAgg.map((row) => ({
    category: row._id.category,
    currency: normalizeRecordCurrency(row._id.currency),
    amount: row.amount,
    count: row.count,
  }));

  const trendByCurrency = trendAgg.map((row) => ({
    month: row._id.month,
    type: row._id.type,
    currency: normalizeRecordCurrency(row._id.currency),
    total: row.total,
    count: row.count,
  }));

  const budgetsRaw = overlappingBudgets.map((b) => ({
    ...serializeWithCurrency(b),
    spentByCurrency: spendingByBudgetId.get(String(b._id)) || [],
  }));
  const transactionCount = totalsByCurrency.reduce((sum, row) => sum + row.count, 0);
  const legacyTransactionCount = totalsByCurrency
    .filter((row) => !row.currency)
    .reduce((sum, row) => sum + row.count, 0);
  const legacyTrendTransactionCount = trendByCurrency
    .filter((row) => !row.currency)
    .reduce((sum, row) => sum + row.count, 0);
  const legacyBudgetCount = budgetsRaw.filter((b) => !b.currency).length;

  // Compute server-side backward-compatible aggregates in targetCurrency using the single canonical helper.
  const incomeSum = sumBucketsToTarget(
    totalsByCurrency.filter((r) => r.type === 'income'),
    targetCurrency,
    rateInfo
  );
  const expenseSum = sumBucketsToTarget(
    totalsByCurrency.filter((r) => r.type === 'expense'),
    targetCurrency,
    rateInfo
  );

  const summaryUnavailable = incomeSum.unavailable || expenseSum.unavailable;
  const rawIncome = summaryUnavailable ? null : incomeSum.total;
  const rawExpenses = summaryUnavailable ? null : expenseSum.total;
  const netSavings =
    rawIncome === null || rawExpenses === null
      ? null
      : Math.round((rawIncome - rawExpenses) * 100) / 100;
  const savingsRate =
    rawIncome === null || rawExpenses === null
      ? null
      : rawIncome > 0
        ? Math.round(((rawIncome - rawExpenses) / rawIncome) * 1000) / 10
        : 0;

  const categoryMap = new Map();
  for (const row of categoryByCurrency) {
    const list = categoryMap.get(row.category) || [];
    list.push(row);
    categoryMap.set(row.category, list);
  }

  let categoryBreakdown = [];
  if (!expenseSum.unavailable) {
    const convertedCategories = [];
    for (const [category, buckets] of categoryMap.entries()) {
      const catSum = sumBucketsToTarget(buckets, targetCurrency, rateInfo);
      if (!catSum.unavailable && catSum.total > 0) {
        convertedCategories.push({
          category,
          rawAmount: catSum.total,
          count: buckets.filter((b) => b.currency && isSupportedCurrency(b.currency)).reduce((s, b) => s + b.count, 0),
        });
      }
    }
    const totalConvertedCat = convertedCategories.reduce((s, c) => s + c.rawAmount, 0);
    categoryBreakdown = convertedCategories
      .map((c) => ({
        category: c.category,
        amount: Math.round(c.rawAmount * 100) / 100,
        count: c.count,
        share: totalConvertedCat > 0 ? Math.round((c.rawAmount / totalConvertedCat) * 1000) / 10 : 0,
      }))
      .sort((a, b) => b.amount - a.amount);
  }

  const trendBucketsMap = new Map();
  for (const row of trendByCurrency) {
    const key = `${row.month}:${row.type}`;
    const list = trendBucketsMap.get(key) || [];
    list.push(row);
    trendBucketsMap.set(key, list);
  }

  const monthlyTrend = recentMonths.map((m) => {
    const incSum = sumBucketsToTarget(
      trendBucketsMap.get(`${m.key}:income`) || [],
      targetCurrency,
      rateInfo
    );
    const expSum = sumBucketsToTarget(
      trendBucketsMap.get(`${m.key}:expense`) || [],
      targetCurrency,
      rateInfo
    );
    return {
      month: m.key,
      label: m.label,
      income: incSum.unavailable ? null : Math.round(incSum.total * 100) / 100,
      expense: expSum.unavailable ? null : Math.round(expSum.total * 100) / 100,
    };
  });

  const budgetAlerts = budgetsRaw
    .map((budget) => {
      if (!budget.currency || !isSupportedCurrency(budget.currency)) return null;
      const limitConv = convertSingleValue(
        budget.limitAmount,
        budget.currency,
        targetCurrency,
        rateInfo
      );
      const spentSum = sumBucketsToTarget(budget.spentByCurrency || [], targetCurrency, rateInfo);
      if (limitConv.value === null || spentSum.unavailable) return null;
      return {
        _id: budget._id,
        category: budget.category,
        currency: budget.currency,
        originalLimitAmount: budget.limitAmount,
        startDate: budget.startDate,
        endDate: budget.endDate,
        durationType: budget.durationType,
        durationDays: budget.durationDays,
        isLegacyMonthly: Boolean(budget.isLegacyMonthly),
        ...computeBudgetStatus(spentSum.total, limitConv.value),
      };
    })
    .filter((b) => b && (b.status === 'warning' || b.status === 'exceeded'))
    .sort((a, b) => b.percentage - a.percentage);

  res.json({
    success: true,
    data: {
      month,
      totalsByCurrency,
      categoryByCurrency,
      trendByCurrency,
      trendMonths: recentMonths,
      budgetsRaw,
      legacySummary: {
        transactionCount: legacyTransactionCount,
        trendTransactionCount: legacyTrendTransactionCount,
        budgetCount: legacyBudgetCount,
      },
      conversionMeta: {
        displayCurrency: targetCurrency,
        status: rateInfo.status,
        asOfDate: rateInfo.asOfDate,
        lastCheckedAt: rateInfo.lastCheckedAt,
        isStale: Boolean(rateInfo.isStale),
        available: Boolean(rateInfo.available),
      },
      summary: {
        totalIncome: rawIncome === null ? null : Math.round(rawIncome * 100) / 100,
        totalExpenses: rawExpenses === null ? null : Math.round(rawExpenses * 100) / 100,
        netSavings,
        savingsRate,
        transactionCount,
        budgetAlertCount: budgetAlerts.length,
        conversionUnavailable: summaryUnavailable,
      },
      categoryBreakdown,
      monthlyTrend,
      budgetAlerts,
      recentTransactions: recentTransactions.map(serializeWithCurrency),
    },
  });
});

module.exports = { getDashboardSummary };
