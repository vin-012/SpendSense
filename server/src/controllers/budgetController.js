const Budget = require('../models/Budget');
const Transaction = require('../models/Transaction');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const {
  getMonthDateRange,
  getMonthStringBounds,
  doDateRangesOverlap,
  computeBudgetEndDate,
  getInclusiveDayCount,
  isValidDateString,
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
} = require('../utils/currencyMath');

function buildBudgetView(budgetDoc, spentBuckets, rateInfo) {
  const withPeriod =
    budgetDoc &&
    budgetDoc.startDate &&
    budgetDoc.endDate &&
    typeof budgetDoc.isLegacyMonthly === 'boolean'
      ? budgetDoc
      : attachResolvedPeriod(budgetDoc) || budgetDoc;
  const budget = serializeWithCurrency(withPeriod);
  const spentByCurrency = spentBuckets.map((row) => ({
    currency: normalizeRecordCurrency(row.currency),
    amount: Number(row.amount ?? row.totalSpent ?? 0),
    count: Number(row.count ?? 0),
  }));

  if (!budget.currency) {
    const legacyExpenseCount = spentByCurrency
      .filter((b) => !b.currency)
      .reduce((acc, b) => acc + b.count, 0);
    return {
      ...budget,
      spentByCurrency,
      spent: null,
      remaining: null,
      percentage: null,
      status: 'legacy_budget',
      conversionStatus: 'legacy_budget',
      legacyExpenseCount,
      unsupportedExpenseCount: spentByCurrency
        .filter((b) => b.currency && !isSupportedCurrency(b.currency))
        .reduce((acc, b) => acc + b.count, 0),
    };
  }

  if (!isSupportedCurrency(budget.currency)) {
    return {
      ...budget,
      spentByCurrency,
      spent: null,
      remaining: null,
      percentage: null,
      status: 'unsupported_currency',
      conversionStatus: 'unsupported_currency',
      legacyExpenseCount: spentByCurrency
        .filter((b) => !b.currency)
        .reduce((acc, b) => acc + b.count, 0),
      unsupportedExpenseCount: spentByCurrency
        .filter((b) => b.currency && !isSupportedCurrency(b.currency))
        .reduce((acc, b) => acc + b.count, 0),
    };
  }

  const sumResult = sumBucketsToTarget(spentByCurrency, budget.currency, rateInfo);
  if (sumResult.unavailable) {
    return {
      ...budget,
      spentByCurrency,
      spent: null,
      remaining: null,
      percentage: null,
      status: 'unavailable',
      conversionStatus: 'unavailable',
      legacyExpenseCount: sumResult.excludedLegacyCount,
      unsupportedExpenseCount: sumResult.excludedUnsupportedCount,
    };
  }

  return {
    ...budget,
    spentByCurrency,
    ...computeBudgetStatus(sumResult.total, budget.limitAmount),
    conversionStatus: sumResult.usedStaleRates ? 'stale' : 'ok',
    legacyExpenseCount: sumResult.excludedLegacyCount,
    unsupportedExpenseCount: sumResult.excludedUnsupportedCount,
  };
}

function resolveValidatedBudgetInput(body) {
  const { durationType, startDate, endDate } = body;
  const trimmedStart = String(startDate || '').trim();
  const trimmedEnd = endDate ? String(endDate).trim() : null;

  if (!isValidDateString(trimmedStart)) {
    throw new AppError('Start date must be a valid YYYY-MM-DD calendar date.', 400);
  }

  if (durationType === 'custom') {
    if (!trimmedEnd || !isValidDateString(trimmedEnd)) {
      throw new AppError('End date is required for a custom date range.', 400);
    }
    if (trimmedEnd < trimmedStart) {
      throw new AppError('End date must be on or after the start date.', 400);
    }
  }

  const resolvedEndDate = computeBudgetEndDate(trimmedStart, durationType, trimmedEnd);
  if (!resolvedEndDate) {
    throw new AppError('Invalid budget duration or date range.', 400);
  }

  return {
    startDate: trimmedStart,
    endDate: resolvedEndDate,
    durationType,
    durationDays: getInclusiveDayCount(trimmedStart, resolvedEndDate),
  };
}

/**
 * Checks for an exact duplicate (user, category, startDate, endDate) against both stored
 * flexible budgets and in-memory resolved legacy monthly budgets.
 */
async function assertNoExactDuplicate(userId, category, startDate, endDate, excludeId = null) {
  const existingDocs = await Budget.find({ user: userId, category }).lean();
  for (const doc of existingDocs) {
    if (excludeId && String(doc._id) === String(excludeId)) continue;
    const resolved = attachResolvedPeriod(doc);
    if (resolved && resolved.startDate === startDate && resolved.endDate === endDate) {
      throw new AppError(
        `A ${category} budget already exists for ${startDate} to ${endDate}.`,
        409
      );
    }
  }
}

function resolveTargetCurrency(req) {
  const requestedDisplay = normalizeCurrencyCode(req.query.displayCurrency);
  const userCurrency = normalizeCurrencyCode(req.user?.currency);
  return isSupportedCurrency(requestedDisplay)
    ? requestedDisplay
    : isSupportedCurrency(userCurrency)
      ? userCurrency
      : null;
}

const listBudgets = asyncHandler(async (req, res) => {
  const { month, start, end } = getMonthDateRange(req.query.month);
  const scope = req.query.scope === 'all' ? 'all' : 'month';
  const monthBounds = getMonthStringBounds(month);
  const targetCurrency = resolveTargetCurrency(req);

  const [allBudgetDocs, monthSpendingAgg, rateInfo] = await Promise.all([
    Budget.find({ user: req.user._id }).lean(),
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
          totalSpent: { $sum: '$amount' },
          count: { $sum: 1 },
        },
      },
    ]),
    getLatestExchangeRates(),
  ]);

  const resolvedBudgets = allBudgetDocs
    .map(attachResolvedPeriod)
    .filter(Boolean)
    .filter((b) =>
      scope === 'all'
        ? true
        : doDateRangesOverlap(b.startDate, b.endDate, monthBounds.startDate, monthBounds.endDate)
    )
    .sort((a, b) => {
      if (a.startDate !== b.startDate) return b.startDate.localeCompare(a.startDate);
      if (a.endDate !== b.endDate) return b.endDate.localeCompare(a.endDate);
      return a.category.localeCompare(b.category);
    });

  const spendingByBudgetId = await aggregateSpendingByBudget(req.user._id, resolvedBudgets);

  const categorySpendingByCurrency = monthSpendingAgg.map((row) => ({
    category: row._id.category,
    currency: normalizeRecordCurrency(row._id.currency),
    amount: row.totalSpent,
    count: row.count,
  }));

  const items = resolvedBudgets.map((budget) =>
    buildBudgetView(budget, spendingByBudgetId.get(String(budget._id)) || [], rateInfo)
  );

  const legacyBudgetCount = items.filter((i) => !i.currency).length;
  const monthLegacyExpenseCount = categorySpendingByCurrency
    .filter((entry) => !entry.currency)
    .reduce((sum, entry) => sum + entry.count, 0);
  const budgetLegacyExpenseCount = items.reduce(
    (sum, i) => sum + (i.legacyExpenseCount || 0),
    0
  );
  const legacyExpenseCount =
    scope === 'month'
      ? Math.max(monthLegacyExpenseCount, budgetLegacyExpenseCount)
      : budgetLegacyExpenseCount;

  const convertibleLimitBuckets = items
    .filter((i) => i.currency && isSupportedCurrency(i.currency))
    .map((i) => ({ currency: i.currency, amount: i.limitAmount, count: 1 }));
  const convertibleSpentBuckets = items
    .filter((i) => i.currency && isSupportedCurrency(i.currency) && i.spent !== null)
    .flatMap((i) => i.spentByCurrency.filter((b) => b.currency && isSupportedCurrency(b.currency)));

  const limitSum = targetCurrency
    ? sumBucketsToTarget(convertibleLimitBuckets, targetCurrency, rateInfo)
    : { total: null, unavailable: convertibleLimitBuckets.length > 0 };
  const spentSum = targetCurrency
    ? sumBucketsToTarget(convertibleSpentBuckets, targetCurrency, rateInfo)
    : { total: null, unavailable: convertibleSpentBuckets.length > 0 };

  const hasAnyUnavailableBudget = items.some((i) => i.conversionStatus === 'unavailable');
  const summaryUnavailable = Boolean(
    limitSum.unavailable || spentSum.unavailable || hasAnyUnavailableBudget
  );

  const summaryBase = summaryUnavailable
    ? {
        limitAmount: null,
        spent: null,
        remaining: null,
        percentage: null,
        status: 'unavailable',
      }
    : computeBudgetStatus(spentSum.total ?? 0, limitSum.total ?? 0);

  res.json({
    success: true,
    data: {
      month,
      scope,
      items,
      categorySpendingByCurrency,
      summary: {
        ...summaryBase,
        count: items.length,
        exceededCount: items.filter((i) => i.status === 'exceeded').length,
        warningCount: items.filter((i) => i.status === 'warning').length,
        legacyBudgetCount,
        legacyExpenseCount,
        conversionUnavailable: summaryUnavailable,
      },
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

const createBudget = asyncHandler(async (req, res) => {
  const { category, limitAmount, currency } = req.body;
  const normalizedCurrency = normalizeCurrencyCode(currency);
  const { startDate, endDate, durationType } = resolveValidatedBudgetInput(req.body);

  await assertNoExactDuplicate(req.user._id, category, startDate, endDate);

  const budgetDoc = await Budget.create({
    user: req.user._id,
    category,
    startDate,
    endDate,
    durationType,
    limitAmount: Number(limitAmount),
    currency: normalizedCurrency,
  });

  const resolved = attachResolvedPeriod(budgetDoc.toJSON());
  const [spendingMap, rateInfo] = await Promise.all([
    aggregateSpendingByBudget(req.user._id, [resolved]),
    getLatestExchangeRates(),
  ]);

  res.status(201).json({
    success: true,
    data: {
      budget: buildBudgetView(resolved, spendingMap.get(String(resolved._id)) || [], rateInfo),
    },
  });
});

const updateBudget = asyncHandler(async (req, res) => {
  const existing = await Budget.findOne({ _id: req.params.id, user: req.user._id });
  if (!existing) {
    throw new AppError('Budget not found.', 404);
  }

  const { category, limitAmount, currency } = req.body;
  const normalizedCurrency = normalizeCurrencyCode(currency);
  const { startDate, endDate, durationType } = resolveValidatedBudgetInput(req.body);

  await assertNoExactDuplicate(req.user._id, category, startDate, endDate, existing._id);

  existing.category = category;
  existing.limitAmount = Number(limitAmount);
  existing.currency = normalizedCurrency;
  existing.startDate = startDate;
  existing.endDate = endDate;
  existing.durationType = durationType;
  // Clear legacy month field if edited into a non-calendar-month range.
  if (existing.month) {
    const legacyBounds = getMonthStringBounds(existing.month);
    if (
      !legacyBounds ||
      durationType !== '1_month' ||
      legacyBounds.startDate !== startDate ||
      legacyBounds.endDate !== endDate
    ) {
      existing.month = undefined;
    }
  }

  await existing.save();

  const resolved = attachResolvedPeriod(existing.toJSON());
  const [spendingMap, rateInfo] = await Promise.all([
    aggregateSpendingByBudget(req.user._id, [resolved]),
    getLatestExchangeRates(),
  ]);

  res.status(200).json({
    success: true,
    data: {
      budget: buildBudgetView(resolved, spendingMap.get(String(resolved._id)) || [], rateInfo),
    },
  });
});

// Backward-compatible monthly upsert endpoint (PUT /api/budgets).
const upsertBudget = asyncHandler(async (req, res) => {
  const { category, month, limitAmount, currency } = req.body;
  const bounds = getMonthStringBounds(month);
  const normalizedCurrency = normalizeCurrencyCode(currency);

  const existing = await Budget.findOne({
    user: req.user._id,
    category,
    $or: [{ month }, { startDate: bounds.startDate, endDate: bounds.endDate }],
  });

  let budgetDoc;
  if (existing) {
    existing.limitAmount = Number(limitAmount);
    existing.currency = normalizedCurrency;
    if (!existing.startDate) existing.startDate = bounds.startDate;
    if (!existing.endDate) existing.endDate = bounds.endDate;
    if (!existing.durationType) existing.durationType = '1_month';
    if (!existing.month) existing.month = month;
    await existing.save();
    budgetDoc = existing.toJSON();
  } else {
    const created = await Budget.create({
      user: req.user._id,
      category,
      month,
      startDate: bounds.startDate,
      endDate: bounds.endDate,
      durationType: '1_month',
      limitAmount: Number(limitAmount),
      currency: normalizedCurrency,
    });
    budgetDoc = created.toJSON();
  }

  const resolved = attachResolvedPeriod(budgetDoc);
  const [spendingMap, rateInfo] = await Promise.all([
    aggregateSpendingByBudget(req.user._id, [resolved]),
    getLatestExchangeRates(),
  ]);

  res.status(200).json({
    success: true,
    data: {
      budget: buildBudgetView(resolved, spendingMap.get(String(resolved._id)) || [], rateInfo),
    },
  });
});

const deleteBudget = asyncHandler(async (req, res) => {
  const deleted = await Budget.findOneAndDelete({
    _id: req.params.id,
    user: req.user._id,
  });

  if (!deleted) {
    throw new AppError('Budget not found.', 404);
  }

  res.json({
    success: true,
    message: 'Budget deleted successfully.',
  });
});

module.exports = {
  listBudgets,
  createBudget,
  updateBudget,
  upsertBudget,
  deleteBudget,
};
