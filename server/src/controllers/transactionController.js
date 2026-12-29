const Transaction = require('../models/Transaction');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { getMonthDateRange, isValidMonth } = require('../utils/date');
const { toCsv } = require('../utils/csv');
const {
  SUPPORTED_CURRENCIES,
  normalizeCurrencyCode,
  isSupportedCurrency,
} = require('../constants/currencies');
const { getLatestExchangeRates } = require('../services/exchangeRateService');
const {
  serializeWithCurrency,
  hasUsableRates,
  convertSingleValue,
} = require('../utils/currencyMath');

const ALLOWED_SORT_FIELDS = {
  date: 'date',
  amount: 'amount',
  title: 'title',
  createdAt: 'createdAt',
};

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildTransactionFilter(userId, query) {
  const filter = { user: userId };

  if (query.type && ['income', 'expense'].includes(query.type)) {
    filter.type = query.type;
  }

  if (query.category && query.category !== 'all') {
    filter.category = query.category;
  }

  if (query.month && isValidMonth(query.month)) {
    const { start, end } = getMonthDateRange(query.month);
    filter.date = { $gte: start, $lt: end };
  } else if (query.startDate || query.endDate) {
    filter.date = {};
    if (query.startDate) {
      filter.date.$gte = new Date(query.startDate);
    }
    if (query.endDate) {
      const end = new Date(query.endDate);
      end.setUTCHours(23, 59, 59, 999);
      filter.date.$lte = end;
    }
  }

  if (query.search && query.search.trim()) {
    const safePattern = new RegExp(escapeRegex(query.search.trim()), 'i');
    filter.$or = [{ title: safePattern }, { notes: safePattern }, { category: safePattern }];
  }

  return filter;
}

function buildMissingCurrencyFilter(baseFilter) {
  return {
    $and: [baseFilter, { $or: [{ currency: null }, { currency: { $exists: false } }] }],
  };
}

function resolveDisplayCurrency(req) {
  const requested = normalizeCurrencyCode(req.query.displayCurrency);
  if (isSupportedCurrency(requested)) return requested;
  const userCurrency = normalizeCurrencyCode(req.user?.currency);
  return isSupportedCurrency(userCurrency) ? userCurrency : null;
}

const listTransactions = asyncHandler(async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 15));
  const skip = (page - 1) * limit;

  const sortField = ALLOWED_SORT_FIELDS[req.query.sortBy] || 'date';
  const sortOrder = req.query.sortOrder === 'asc' ? 1 : -1;
  const filter = buildTransactionFilter(req.user._id, req.query);
  const displayCurrency = resolveDisplayCurrency(req);

  const [total, legacyCount, rateInfo] = await Promise.all([
    Transaction.countDocuments(filter),
    Transaction.countDocuments(buildMissingCurrencyFilter(filter)),
    sortField === 'amount' ? getLatestExchangeRates() : Promise.resolve(null),
  ]);

  let items;
  let sortMode = 'default';

  if (sortField === 'amount') {
    const distinctAgg = await Transaction.aggregate([
      { $match: filter },
      { $group: { _id: { $ifNull: ['$currency', null] } } },
    ]);
    const currencyKeys = distinctAgg.map((row) =>
      row._id ? normalizeCurrencyCode(row._id) : null
    );
    const supportedPresent = currencyKeys.filter((c) => c && isSupportedCurrency(c));
    const hasUnsupported = currencyKeys.some((c) => c && !isSupportedCurrency(c));

    const sortGroupExpr = {
      $cond: [{ $in: [{ $ifNull: ['$currency', null] }, SUPPORTED_CURRENCIES] }, 0, 1],
    };

    if (supportedPresent.length <= 1 && !hasUnsupported) {
      sortMode = 'same_currency';
      items = await Transaction.aggregate([
        { $match: filter },
        { $addFields: { _sortGroup: sortGroupExpr } },
        { $sort: { _sortGroup: 1, amount: sortOrder, createdAt: -1, _id: -1 } },
        { $skip: skip },
        { $limit: limit },
        { $project: { _sortGroup: 0, __v: 0 } },
      ]);
    } else if (displayCurrency && hasUsableRates(rateInfo)) {
      sortMode = 'converted';
      const branches = SUPPORTED_CURRENCIES.map((code) => ({
        case: { $eq: [{ $ifNull: ['$currency', null] }, code] },
        then: { $multiply: ['$amount', rateInfo.rates[displayCurrency] / rateInfo.rates[code]] },
      }));

      items = await Transaction.aggregate([
        { $match: filter },
        {
          $addFields: {
            _sortGroup: sortGroupExpr,
            _sortAmount: {
              $switch: {
                branches,
                default: '$amount',
              },
            },
          },
        },
        { $sort: { _sortGroup: 1, _sortAmount: sortOrder, createdAt: -1, _id: -1 } },
        { $skip: skip },
        { $limit: limit },
        { $project: { _sortGroup: 0, _sortAmount: 0, __v: 0 } },
      ]);
    } else {
      sortMode = 'raw_fallback';
      items = await Transaction.aggregate([
        { $match: filter },
        { $addFields: { _sortGroup: sortGroupExpr } },
        { $sort: { _sortGroup: 1, amount: sortOrder, createdAt: -1, _id: -1 } },
        { $skip: skip },
        { $limit: limit },
        { $project: { _sortGroup: 0, __v: 0 } },
      ]);
    }
  } else {
    const sort = { [sortField]: sortOrder, createdAt: -1 };
    items = await Transaction.find(filter).sort(sort).skip(skip).limit(limit).lean();
  }

  const serializedItems = items.map(serializeWithCurrency);

  res.json({
    success: true,
    data: {
      items: serializedItems,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
      meta: {
        displayCurrency,
        sortMode,
        ratesStatus: rateInfo ? rateInfo.status : null,
        asOfDate: rateInfo ? rateInfo.asOfDate : null,
        isStale: rateInfo ? Boolean(rateInfo.isStale) : null,
        legacyCount,
      },
    },
  });
});

const getTransactionById = asyncHandler(async (req, res) => {
  const transaction = await Transaction.findOne({
    _id: req.params.id,
    user: req.user._id,
  });

  if (!transaction) {
    throw new AppError('Transaction not found.', 404);
  }

  res.json({
    success: true,
    data: { transaction: serializeWithCurrency(transaction) },
  });
});

const createTransaction = asyncHandler(async (req, res) => {
  const { title, amount, currency, type, category, date, paymentMethod, notes } = req.body;

  const transaction = await Transaction.create({
    user: req.user._id,
    title,
    amount: Number(amount),
    currency: normalizeCurrencyCode(currency),
    type,
    category,
    date: date ? new Date(date) : new Date(),
    paymentMethod,
    notes,
  });

  res.status(201).json({
    success: true,
    data: { transaction: serializeWithCurrency(transaction) },
  });
});

const updateTransaction = asyncHandler(async (req, res) => {
  const allowedFields = [
    'title',
    'amount',
    'currency',
    'type',
    'category',
    'date',
    'paymentMethod',
    'notes',
  ];
  const updates = {};

  for (const field of allowedFields) {
    if (req.body[field] !== undefined) {
      if (field === 'amount') {
        updates[field] = Number(req.body[field]);
      } else if (field === 'date') {
        updates[field] = new Date(req.body[field]);
      } else if (field === 'currency') {
        updates[field] = normalizeCurrencyCode(req.body[field]);
      } else {
        updates[field] = req.body[field];
      }
    }
  }

  const transaction = await Transaction.findOneAndUpdate(
    { _id: req.params.id, user: req.user._id },
    updates,
    { new: true, runValidators: true }
  );

  if (!transaction) {
    throw new AppError('Transaction not found.', 404);
  }

  res.json({
    success: true,
    data: { transaction: serializeWithCurrency(transaction) },
  });
});

const deleteTransaction = asyncHandler(async (req, res) => {
  const transaction = await Transaction.findOneAndDelete({
    _id: req.params.id,
    user: req.user._id,
  });

  if (!transaction) {
    throw new AppError('Transaction not found.', 404);
  }

  res.json({
    success: true,
    message: 'Transaction deleted successfully.',
  });
});

const exportTransactionsCsv = asyncHandler(async (req, res) => {
  const filter = buildTransactionFilter(req.user._id, req.query);
  const requestedDisplayCurrency = normalizeCurrencyCode(req.query.displayCurrency);
  const includeConversion = isSupportedCurrency(requestedDisplayCurrency);

  const [items, rateInfo] = await Promise.all([
    Transaction.find(filter).sort({ date: -1, createdAt: -1 }).limit(2000).lean(),
    includeConversion ? getLatestExchangeRates() : Promise.resolve(null),
  ]);

  const columns = [
    { label: 'Date', value: (row) => new Date(row.date).toISOString().slice(0, 10) },
    { label: 'Title', key: 'title' },
    { label: 'Type', key: 'type' },
    { label: 'Category', key: 'category' },
    { label: 'Amount', value: (row) => Number(row.amount).toFixed(2) },
    { label: 'Currency', value: (row) => normalizeCurrencyCode(row.currency) || 'Unspecified' },
    { label: 'Payment Method', key: 'paymentMethod' },
    { label: 'Notes', key: 'notes' },
  ];

  if (includeConversion) {
    columns.push(
      { label: 'Display Currency', value: () => requestedDisplayCurrency },
      {
        label: 'Converted Amount',
        value: (row) => {
          const result = convertSingleValue(
            row.amount,
            row.currency,
            requestedDisplayCurrency,
            rateInfo
          );
          return result.value === null ? '' : result.value.toFixed(2);
        },
      },
      {
        label: 'Rate Date',
        value: (row) => {
          const result = convertSingleValue(
            row.amount,
            row.currency,
            requestedDisplayCurrency,
            rateInfo
          );
          if (result.status === 'converted' || result.status === 'converted_stale') {
            return rateInfo?.asOfDate || '';
          }
          return '';
        },
      },
      {
        label: 'Conversion Status',
        value: (row) =>
          convertSingleValue(row.amount, row.currency, requestedDisplayCurrency, rateInfo).status,
      }
    );
  }

  const csv = toCsv(items, columns);

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="spendsense-transactions.csv"');
  res.status(200).send(csv);
});

module.exports = {
  listTransactions,
  getTransactionById,
  createTransaction,
  updateTransaction,
  deleteTransaction,
  exportTransactionsCsv,
};
