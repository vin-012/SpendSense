const express = require('express');
const { body, param, query } = require('express-validator');
const {
  listBudgets,
  createBudget,
  updateBudget,
  upsertBudget,
  deleteBudget,
} = require('../controllers/budgetController');
const { protect } = require('../middleware/auth');
const { handleValidation } = require('../middleware/validate');
const { EXPENSE_CATEGORIES } = require('../constants/categories');
const { SUPPORTED_CURRENCIES } = require('../constants/currencies');
const { BUDGET_DURATION_TYPES, isValidDateString } = require('../utils/date');

const router = express.Router();

router.use(protect);

const budgetBodyValidators = [
  body('category').isIn(EXPENSE_CATEGORIES).withMessage('Please select a valid expense category'),
  body('durationType')
    .isString()
    .withMessage('Duration type is required')
    .bail()
    .trim()
    .isIn(BUDGET_DURATION_TYPES)
    .withMessage(
      'Duration must be one of: 1_day, 1_week, 10_days, 1_month, 2_months, 1_year, custom'
    ),
  body('startDate')
    .isString()
    .withMessage('Start date is required')
    .bail()
    .trim()
    .custom((val) => isValidDateString(val))
    .withMessage('Start date must be a valid YYYY-MM-DD calendar date'),
  body('endDate')
    .optional({ nullable: true, checkFalsy: true })
    .isString()
    .withMessage('End date must be a valid YYYY-MM-DD calendar date')
    .bail()
    .trim()
    .custom((val) => isValidDateString(val))
    .withMessage('End date must be a valid YYYY-MM-DD calendar date'),
  body('limitAmount')
    .isFloat({ min: 1, max: 100000000 })
    .withMessage('Budget limit must be at least 1'),
  body('currency')
    .exists({ checkFalsy: true })
    .withMessage('Currency is required')
    .bail()
    .isString()
    .withMessage('Currency must be INR, USD, or EUR')
    .trim()
    .toUpperCase()
    .isIn(SUPPORTED_CURRENCIES)
    .withMessage('Currency must be INR, USD, or EUR'),
];

router.get(
  '/',
  [
    query('month')
      .optional()
      .matches(/^\d{4}-(0[1-9]|1[0-2])$/)
      .withMessage('Month must follow YYYY-MM format'),
    query('scope')
      .optional()
      .isIn(['month', 'all'])
      .withMessage('scope must be month or all'),
    query('displayCurrency')
      .optional()
      .isString()
      .withMessage('displayCurrency must be INR, USD, or EUR')
      .trim()
      .toUpperCase()
      .isIn(SUPPORTED_CURRENCIES)
      .withMessage('displayCurrency must be INR, USD, or EUR'),
    handleValidation,
  ],
  listBudgets
);

router.post('/', [...budgetBodyValidators, handleValidation], createBudget);

router.put(
  '/:id',
  [
    param('id').isMongoId().withMessage('Invalid budget ID'),
    ...budgetBodyValidators,
    handleValidation,
  ],
  updateBudget
);

// Backward-compatible monthly upsert endpoint.
router.put(
  '/',
  [
    body('category').isIn(EXPENSE_CATEGORIES).withMessage('Please select a valid expense category'),
    body('month')
      .matches(/^\d{4}-(0[1-9]|1[0-2])$/)
      .withMessage('Month must follow YYYY-MM format'),
    body('limitAmount')
      .isFloat({ min: 1, max: 100000000 })
      .withMessage('Budget limit must be at least 1'),
    body('currency')
      .exists({ checkFalsy: true })
      .withMessage('Currency is required')
      .bail()
      .isString()
      .withMessage('Currency must be INR, USD, or EUR')
      .trim()
      .toUpperCase()
      .isIn(SUPPORTED_CURRENCIES)
      .withMessage('Currency must be INR, USD, or EUR'),
    handleValidation,
  ],
  upsertBudget
);

router.delete(
  '/:id',
  [param('id').isMongoId().withMessage('Invalid budget ID'), handleValidation],
  deleteBudget
);

module.exports = router;
