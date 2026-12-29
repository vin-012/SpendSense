const mongoose = require('mongoose');
const { EXPENSE_CATEGORIES } = require('../constants/categories');
const { ALL_KNOWN_CURRENCIES } = require('../constants/currencies');
const { BUDGET_DURATION_TYPES } = require('../utils/date');

const budgetSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    category: {
      type: String,
      required: [true, 'Category is required'],
      enum: {
        values: EXPENSE_CATEGORIES,
        message: 'Budget category must be a valid expense category',
      },
    },
    // Optional for Stage F3 flexible budgets; preserved for existing legacy monthly records.
    month: {
      type: String,
      match: [/^\d{4}-(0[1-9]|1[0-2])$/, 'Month must follow YYYY-MM format'],
      default: undefined,
    },
    startDate: {
      type: String,
      match: [/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Start date must follow YYYY-MM-DD format'],
      default: undefined,
    },
    endDate: {
      type: String,
      match: [/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'End date must follow YYYY-MM-DD format'],
      default: undefined,
    },
    durationType: {
      type: String,
      enum: {
        values: BUDGET_DURATION_TYPES,
        message: 'Duration must be one of: 1_day, 1_week, 10_days, 1_month, 2_months, 1_year, custom',
      },
      default: undefined,
    },
    limitAmount: {
      type: Number,
      required: [true, 'Budget limit is required'],
      min: [1, 'Budget limit must be at least 1'],
      max: [100000000, 'Budget limit exceeds the maximum allowed value'],
    },
    currency: {
      type: String,
      uppercase: true,
      // Explicitly NO default so legacy budgets without currency are never silently assumed to be USD.
      enum: {
        values: ALL_KNOWN_CURRENCIES,
        message: 'Invalid currency code',
      },
      default: undefined,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        ret.currency = ret.currency || null;
        delete ret.__v;
        return ret;
      },
    },
  }
);

// Stage F3 partial unique index preventing exact duplicate date ranges for the same user & category.
// Note: Do NOT drop existing legacy indexes from code; run the documented manual migration separately.
budgetSchema.index(
  { user: 1, category: 1, startDate: 1, endDate: 1 },
  {
    unique: true,
    partialFilterExpression: {
      startDate: { $type: 'string' },
      endDate: { $type: 'string' },
    },
  }
);

module.exports = mongoose.model('Budget', budgetSchema);
