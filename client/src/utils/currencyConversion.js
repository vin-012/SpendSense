import {
  normalizeCurrencyCode,
  isSupportedCurrency,
  isLegacyCurrency,
} from '../constants/currencies.js';

function isPositiveFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function hasUsableRates(rateState) {
  if (!rateState || !rateState.available || !rateState.rates) return false;
  return (
    isPositiveFiniteNumber(rateState.rates.USD) &&
    isPositiveFiniteNumber(rateState.rates.INR) &&
    isPositiveFiniteNumber(rateState.rates.EUR)
  );
}

/**
 * Converts a monetary amount between INR, USD, and EUR using USD-based reference rates.
 * Full precision is preserved; callers round only at final display.
 * Same-currency conversion always succeeds even when exchange rates are unavailable.
 */
export function convertMoney(amount, fromCurrency, toCurrency, rateState) {
  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount)) {
    return { value: null, status: 'invalid_amount', usedStaleRates: false };
  }

  const from = normalizeCurrencyCode(fromCurrency);
  const to = normalizeCurrencyCode(toCurrency);

  if (!from) {
    return { value: null, status: 'legacy_unspecified', usedStaleRates: false };
  }

  if (!isSupportedCurrency(from)) {
    return { value: null, status: 'unsupported_currency', usedStaleRates: false };
  }

  if (!to || !isSupportedCurrency(to)) {
    if (from === to) {
      return { value: numericAmount, status: 'same_currency', usedStaleRates: false };
    }
    return {
      value: null,
      status: to && isLegacyCurrency(to) ? 'unsupported_display' : 'unavailable',
      usedStaleRates: false,
    };
  }

  if (from === to) {
    return { value: numericAmount, status: 'same_currency', usedStaleRates: false };
  }

  if (!hasUsableRates(rateState)) {
    return { value: null, status: 'unavailable', usedStaleRates: false };
  }

  // USD is treated as 1 (or the validated provider USD entry) for cross-currency math:
  // convertedAmount = amount * (rateTo / rateFrom)
  const rateFrom = from === 'USD' ? 1 : rateState.rates[from];
  const rateTo = to === 'USD' ? 1 : rateState.rates[to];
  if (!isPositiveFiniteNumber(rateFrom) || !isPositiveFiniteNumber(rateTo)) {
    return { value: null, status: 'unavailable', usedStaleRates: false };
  }

  return {
    value: numericAmount * (rateTo / rateFrom),
    status: rateState.isStale ? 'converted_stale' : 'converted',
    usedStaleRates: Boolean(rateState.isStale),
  };
}

/**
 * Sums currency-grouped buckets [{ currency, amount|total, count }] into toCurrency.
 * Never mixes raw currencies, never fabricates rates, and tracks legacy/unsupported exclusions.
 */
export function sumCurrencyBuckets(buckets = [], toCurrency, rateState) {
  const safeBuckets = Array.isArray(buckets) ? buckets : [];
  let total = 0;
  let convertedCount = 0;
  let excludedLegacyCount = 0;
  let excludedUnsupportedCount = 0;
  let unavailable = false;
  let usedStaleRates = false;

  for (const bucket of safeBuckets) {
    const rawAmount = Number(bucket.amount ?? bucket.total ?? 0);
    const count = Number(bucket.count ?? 1);
    const from = normalizeCurrencyCode(bucket.currency);

    if (!from) {
      excludedLegacyCount += count;
      continue;
    }

    if (!isSupportedCurrency(from)) {
      excludedUnsupportedCount += count;
      continue;
    }

    const res = convertMoney(rawAmount, from, toCurrency, rateState);
    if (res.value === null) {
      unavailable = true;
      continue;
    }

    total += res.value;
    convertedCount += count;
    if (res.usedStaleRates) {
      usedStaleRates = true;
    }
  }

  return {
    total: unavailable ? null : total,
    convertedCount,
    excludedLegacyCount,
    excludedUnsupportedCount,
    unavailable,
    usedStaleRates,
  };
}

function classifyBudgetRatio(spent, limit) {
  const percentage = limit > 0 ? Math.round((spent / limit) * 1000) / 10 : 0;
  let status = 'on_track';
  if (percentage >= 100) {
    status = 'exceeded';
  } else if (percentage >= 80) {
    status = 'warning';
  }
  return {
    spent,
    limitAmount: limit,
    remaining: limit - spent,
    percentage,
    status,
  };
}

/**
 * Computes budget metrics in displayCurrency using full-precision converted limit and spending.
 * Never compares limits and spending in different currencies without conversion.
 */
export function computeBudgetMetrics(budget, expenseBuckets = [], displayCurrency, rateState) {
  const originalCurrency = normalizeCurrencyCode(budget?.currency) || null;
  const originalLimitAmount = Number(budget?.limitAmount ?? 0);
  const safeBuckets = Array.isArray(expenseBuckets) ? expenseBuckets : [];

  const legacyExpenseCount = safeBuckets
    .filter((b) => !normalizeCurrencyCode(b.currency))
    .reduce((sum, b) => sum + Number(b.count ?? 1), 0);
  const unsupportedExpenseCount = safeBuckets
    .filter((b) => {
      const code = normalizeCurrencyCode(b.currency);
      return code && !isSupportedCurrency(code);
    })
    .reduce((sum, b) => sum + Number(b.count ?? 1), 0);

  if (!originalCurrency) {
    return {
      ...budget,
      currency: null,
      originalLimitAmount,
      spent: null,
      limitAmount: null,
      remaining: null,
      percentage: null,
      status: 'legacy_budget',
      conversionStatus: 'legacy_budget',
      legacyExpenseCount,
      unsupportedExpenseCount,
      usedStaleRates: false,
    };
  }

  if (!isSupportedCurrency(originalCurrency)) {
    return {
      ...budget,
      currency: originalCurrency,
      originalLimitAmount,
      spent: null,
      limitAmount: null,
      remaining: null,
      percentage: null,
      status: 'unsupported_currency',
      conversionStatus: 'unsupported_currency',
      legacyExpenseCount,
      unsupportedExpenseCount,
      usedStaleRates: false,
    };
  }

  // Convert into displayCurrency when supported; otherwise evaluate ratio in the budget's own currency.
  const canConvertToDisplay = Boolean(
    displayCurrency && isSupportedCurrency(normalizeCurrencyCode(displayCurrency))
  );
  const evalCurrency = canConvertToDisplay ? normalizeCurrencyCode(displayCurrency) : originalCurrency;

  const limitRes = convertMoney(originalLimitAmount, originalCurrency, evalCurrency, rateState);
  const spentRes = sumCurrencyBuckets(safeBuckets, evalCurrency, rateState);

  if (limitRes.value === null || spentRes.unavailable) {
    return {
      ...budget,
      currency: originalCurrency,
      originalLimitAmount,
      displayCurrency: evalCurrency,
      spent: null,
      limitAmount: null,
      remaining: null,
      percentage: null,
      status: 'unavailable',
      conversionStatus: 'unavailable',
      legacyExpenseCount: spentRes.excludedLegacyCount,
      unsupportedExpenseCount: spentRes.excludedUnsupportedCount,
      usedStaleRates: false,
    };
  }

  const usedStaleRates = Boolean(limitRes.usedStaleRates || spentRes.usedStaleRates);
  const metrics = classifyBudgetRatio(spentRes.total, limitRes.value);

  return {
    ...budget,
    currency: originalCurrency,
    originalLimitAmount,
    displayCurrency: evalCurrency,
    ...metrics,
    conversionStatus: !canConvertToDisplay
      ? 'unsupported_display'
      : usedStaleRates
        ? 'stale'
        : 'ok',
    legacyExpenseCount: spentRes.excludedLegacyCount,
    unsupportedExpenseCount: spentRes.excludedUnsupportedCount,
    usedStaleRates,
  };
}

/**
 * Computes BudgetsPage items and summary directly from raw currency-grouped API data.
 */
export function computeBudgetsViewModel(budgetsData, displayCurrency, rateState) {
  const rawItems = Array.isArray(budgetsData?.items) ? budgetsData.items : [];
  const target = normalizeCurrencyCode(displayCurrency);
  const hasUnsupportedDisplay = Boolean(target && !isSupportedCurrency(target));

  const items = rawItems.map((item) =>
    computeBudgetMetrics(item, item.spentByCurrency || [], target, rateState)
  );

  let excludedLegacyBudgetCount = 0;
  let excludedLegacyExpenseCount = Number(budgetsData?.summary?.legacyExpenseCount ?? 0);
  let totalLimit = 0;
  let totalSpent = 0;
  let conversionUnavailable = hasUnsupportedDisplay && rawItems.some((i) => i.currency);
  let usedStaleRates = false;

  for (const item of items) {
    if (item.conversionStatus === 'legacy_budget') {
      excludedLegacyBudgetCount += 1;
      continue;
    }
    if (item.conversionStatus === 'unsupported_currency') {
      continue;
    }
    if (item.conversionStatus === 'unavailable' || item.conversionStatus === 'unsupported_display') {
      conversionUnavailable = true;
      continue;
    }
    totalLimit += item.limitAmount;
    totalSpent += item.spent;
    if (item.usedStaleRates) {
      usedStaleRates = true;
    }
  }

  if (!budgetsData?.summary && items.length > 0) {
    excludedLegacyExpenseCount = items.reduce((s, i) => s + (i.legacyExpenseCount || 0), 0);
  }

  const summaryBase = conversionUnavailable
    ? {
        limitAmount: null,
        spent: null,
        remaining: null,
        percentage: null,
        status: 'unavailable',
      }
    : classifyBudgetRatio(totalSpent, totalLimit);

  return {
    items,
    summary: {
      ...summaryBase,
      count: items.length,
      exceededCount: items.filter((i) => i.status === 'exceeded').length,
      warningCount: items.filter((i) => i.status === 'warning').length,
      legacyBudgetCount: excludedLegacyBudgetCount,
      legacyExpenseCount: excludedLegacyExpenseCount,
    },
    hasUnsupportedDisplay,
    conversionUnavailable,
    usedStaleRates,
    excludedLegacyBudgetCount,
    excludedLegacyExpenseCount,
  };
}

/**
 * Computes DashboardPage KPIs, charts, category breakdown, and budget alerts from raw currency buckets.
 * All intermediate sums and percentages use full precision before display formatting.
 */
export function computeDashboardViewModel(dashboardData, displayCurrency, rateState) {
  const target = normalizeCurrencyCode(displayCurrency);
  const hasUnsupportedDisplay = Boolean(target && !isSupportedCurrency(target));

  const totalsByCurrency = Array.isArray(dashboardData?.totalsByCurrency)
    ? dashboardData.totalsByCurrency
    : [];
  const categoryByCurrency = Array.isArray(dashboardData?.categoryByCurrency)
    ? dashboardData.categoryByCurrency
    : [];
  const trendByCurrency = Array.isArray(dashboardData?.trendByCurrency)
    ? dashboardData.trendByCurrency
    : [];
  const trendMonths = Array.isArray(dashboardData?.trendMonths)
    ? dashboardData.trendMonths
    : [];
  const budgetsRaw = Array.isArray(dashboardData?.budgetsRaw)
    ? dashboardData.budgetsRaw
    : [];

  const incomeSum = sumCurrencyBuckets(
    totalsByCurrency.filter((r) => r.type === 'income'),
    target,
    rateState
  );
  const expenseSum = sumCurrencyBuckets(
    totalsByCurrency.filter((r) => r.type === 'expense'),
    target,
    rateState
  );

  const summaryUnavailable = Boolean(incomeSum.unavailable || expenseSum.unavailable);
  const totalIncome = summaryUnavailable ? null : incomeSum.total;
  const totalExpenses = summaryUnavailable ? null : expenseSum.total;
  const netSavings =
    totalIncome === null || totalExpenses === null ? null : totalIncome - totalExpenses;
  const savingsRate =
    totalIncome === null || totalExpenses === null
      ? null
      : totalIncome > 0
        ? Math.round(((totalIncome - totalExpenses) / totalIncome) * 1000) / 10
        : 0;

  let usedStaleRates = Boolean(incomeSum.usedStaleRates || expenseSum.usedStaleRates);
  let conversionUnavailable = summaryUnavailable;

  // Group expenses by category for pie chart and budget alerts.
  const categoryMap = new Map();
  for (const row of categoryByCurrency) {
    const list = categoryMap.get(row.category) || [];
    list.push(row);
    categoryMap.set(row.category, list);
  }

  let categoryBreakdown = [];
  if (!expenseSum.unavailable) {
    const convertedCats = [];
    for (const [category, buckets] of categoryMap.entries()) {
      const catSum = sumCurrencyBuckets(buckets, target, rateState);
      if (catSum.usedStaleRates) usedStaleRates = true;
      if (catSum.unavailable) {
        conversionUnavailable = true;
        convertedCats.length = 0;
        break;
      }
      if (catSum.total > 0) {
        convertedCats.push({
          category,
          amount: catSum.total,
          count: catSum.convertedCount,
        });
      }
    }
    const fullCatTotal = convertedCats.reduce((sum, c) => sum + c.amount, 0);
    categoryBreakdown = convertedCats
      .map((c) => ({
        category: c.category,
        amount: c.amount,
        count: c.count,
        share: fullCatTotal > 0 ? Math.round((c.amount / fullCatTotal) * 1000) / 10 : 0,
      }))
      .sort((a, b) => b.amount - a.amount);
  }

  // Monthly 6-month trend buckets
  const trendMap = new Map();
  for (const row of trendByCurrency) {
    const key = `${row.month}:${row.type}`;
    const list = trendMap.get(key) || [];
    list.push(row);
    trendMap.set(key, list);
  }

  let trendUnavailable = false;
  const monthlyTrend = trendMonths.map((m) => {
    const inc = sumCurrencyBuckets(trendMap.get(`${m.key}:income`) || [], target, rateState);
    const exp = sumCurrencyBuckets(trendMap.get(`${m.key}:expense`) || [], target, rateState);
    if (inc.usedStaleRates || exp.usedStaleRates) usedStaleRates = true;
    if (inc.unavailable || exp.unavailable) {
      trendUnavailable = true;
      conversionUnavailable = true;
    }
    return {
      month: m.key,
      label: m.label,
      income: inc.unavailable ? null : inc.total,
      expense: exp.unavailable ? null : exp.total,
    };
  });

  // Budget alerts evaluated with full-precision converted spending & limits.
  // Use each budget's own spentByCurrency (full inclusive budget window) when provided by Stage F3 API.
  const budgetAlertItems = budgetsRaw
    .map((budget) =>
      computeBudgetMetrics(
        budget,
        Array.isArray(budget.spentByCurrency)
          ? budget.spentByCurrency
          : categoryMap.get(budget.category) || [],
        target,
        rateState
      )
    );

  const unavailableBudgetAlertsCount = budgetAlertItems.filter(
    (b) => b.conversionStatus === 'unavailable'
  ).length;
  if (unavailableBudgetAlertsCount > 0) conversionUnavailable = true;
  if (budgetAlertItems.some((b) => b.usedStaleRates)) usedStaleRates = true;

  const budgetAlerts = budgetAlertItems
    .filter((b) => b.status === 'warning' || b.status === 'exceeded')
    .sort((a, b) => b.percentage - a.percentage);

  const transactionCount = totalsByCurrency.reduce((sum, r) => sum + Number(r.count || 0), 0);
  const legacySummary = dashboardData?.legacySummary || {
    transactionCount:
      incomeSum.excludedLegacyCount + expenseSum.excludedLegacyCount,
    trendTransactionCount: 0,
    budgetCount: budgetsRaw.filter((b) => !normalizeCurrencyCode(b.currency)).length,
  };

  return {
    summary: {
      totalIncome,
      totalExpenses,
      netSavings,
      savingsRate,
      transactionCount,
      budgetAlertCount: budgetAlerts.length,
      conversionUnavailable: summaryUnavailable,
    },
    categoryBreakdown,
    categoryUnavailable: Boolean(expenseSum.unavailable),
    monthlyTrend,
    trendUnavailable,
    budgetAlerts,
    unavailableBudgetAlertsCount,
    legacySummary,
    hasUnsupportedDisplay,
    conversionUnavailable,
    usedStaleRates,
  };
}
