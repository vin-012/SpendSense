const Transaction = require('../models/Transaction');
const { toInclusiveRangeBounds, resolveBudgetPeriod } = require('./date');
const { normalizeRecordCurrency } = require('./currencyMath');

function computeBudgetStatus(spent, limitAmount) {
  const safeSpent = Number(spent) || 0;
  const safeLimit = Number(limitAmount) || 0;
  const percentage = safeLimit > 0 ? Math.round((safeSpent / safeLimit) * 1000) / 10 : 0;
  const remaining = Math.round((safeLimit - safeSpent) * 100) / 100;

  let status = 'on_track';
  if (percentage >= 100) {
    status = 'exceeded';
  } else if (percentage >= 80) {
    status = 'warning';
  }

  return {
    spent: Math.round(safeSpent * 100) / 100,
    limitAmount: safeLimit,
    remaining,
    percentage,
    status,
  };
}

/**
 * Attaches resolved in-memory period fields (startDate, endDate, durationType, durationDays, isLegacyMonthly)
 * without mutating the stored MongoDB document.
 */
function attachResolvedPeriod(budgetDoc) {
  const period = resolveBudgetPeriod(budgetDoc);
  if (!period) return null;
  return {
    ...budgetDoc,
    month: budgetDoc.month || null,
    startDate: period.startDate,
    endDate: period.endDate,
    durationType: period.durationType,
    durationDays: period.durationDays,
    isLegacyMonthly: period.isLegacyMonthly,
  };
}

/**
 * Aggregates expense spending across each budget's OWN complete inclusive [startDate, endDate] range
 * using a single MongoDB aggregation query grouped by (category, currency, UTC date).
 * Returns Map<budgetIdString, Array<{ currency, amount, count }>>.
 */
async function aggregateSpendingByBudget(userId, resolvedBudgets) {
  const resultMap = new Map();
  if (!Array.isArray(resolvedBudgets) || resolvedBudgets.length === 0) {
    return resultMap;
  }

  let minStart = resolvedBudgets[0].startDate;
  let maxEnd = resolvedBudgets[0].endDate;
  const categories = new Set();

  for (const b of resolvedBudgets) {
    if (b.startDate < minStart) minStart = b.startDate;
    if (b.endDate > maxEnd) maxEnd = b.endDate;
    categories.add(b.category);
    resultMap.set(String(b._id), []);
  }

  const bounds = toInclusiveRangeBounds(minStart, maxEnd);
  if (!bounds) {
    return resultMap;
  }

  const rows = await Transaction.aggregate([
    {
      $match: {
        user: userId,
        type: 'expense',
        category: { $in: Array.from(categories) },
        date: { $gte: bounds.start, $lte: bounds.end },
      },
    },
    {
      $group: {
        _id: {
          category: '$category',
          currency: { $ifNull: ['$currency', null] },
          day: { $dateToString: { format: '%Y-%m-%d', date: '$date', timezone: 'UTC' } },
        },
        totalSpent: { $sum: '$amount' },
        count: { $sum: 1 },
      },
    },
  ]);

  for (const budget of resolvedBudgets) {
    const currencyBuckets = new Map();
    for (const row of rows) {
      if (row._id.category !== budget.category) continue;
      if (row._id.day < budget.startDate || row._id.day > budget.endDate) continue;

      const currency = normalizeRecordCurrency(row._id.currency);
      const key = currency || '__NULL__';
      const existing = currencyBuckets.get(key) || {
        currency,
        amount: 0,
        count: 0,
      };
      existing.amount += Number(row.totalSpent || 0);
      existing.count += Number(row.count || 0);
      currencyBuckets.set(key, existing);
    }
    resultMap.set(String(budget._id), Array.from(currencyBuckets.values()));
  }

  return resultMap;
}

module.exports = {
  computeBudgetStatus,
  attachResolvedPeriod,
  aggregateSpendingByBudget,
};
