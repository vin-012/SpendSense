const express = require('express');
const { query } = require('express-validator');
const { getReport, exportReportCsv } = require('../controllers/reportController');
const { protect } = require('../middleware/auth');
const { handleValidation } = require('../middleware/validate');
const { SUPPORTED_CURRENCIES } = require('../constants/currencies');
const { isValidDateString } = require('../utils/date');

const router = express.Router();

router.use(protect);

const reportValidators = [
  query('periodType')
    .optional()
    .isIn(['monthly', 'quarterly', 'yearly', 'custom'])
    .withMessage('periodType must be monthly, quarterly, yearly, or custom'),
  query('month')
    .optional()
    .matches(/^\d{4}-(0[1-9]|1[0-2])$/)
    .withMessage('Month must follow YYYY-MM format'),
  query('year')
    .optional()
    .isInt({ min: 2000, max: 2100 })
    .withMessage('Year must be between 2000 and 2100'),
  query('quarter')
    .optional()
    .isInt({ min: 1, max: 4 })
    .withMessage('Quarter must be between 1 and 4'),
  query('startDate')
    .optional()
    .custom((val) => isValidDateString(val))
    .withMessage('startDate must be a valid YYYY-MM-DD date'),
  query('endDate')
    .optional()
    .custom((val) => isValidDateString(val))
    .withMessage('endDate must be a valid YYYY-MM-DD date'),
  query('displayCurrency')
    .optional()
    .isString()
    .withMessage('displayCurrency must be INR, USD, or EUR')
    .trim()
    .toUpperCase()
    .isIn(SUPPORTED_CURRENCIES)
    .withMessage('displayCurrency must be INR, USD, or EUR'),
  handleValidation,
];

router.get('/', reportValidators, getReport);
router.get('/export', reportValidators, exportReportCsv);

module.exports = router;
