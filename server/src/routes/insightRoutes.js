const express = require('express');
const { query } = require('express-validator');
const { getInsights } = require('../controllers/insightController');
const { protect } = require('../middleware/auth');
const { handleValidation } = require('../middleware/validate');
const { SUPPORTED_CURRENCIES } = require('../constants/currencies');

const router = express.Router();

router.use(protect);

router.get(
  '/',
  [
    query('month')
      .optional()
      .matches(/^\d{4}-(0[1-9]|1[0-2])$/)
      .withMessage('Month must follow YYYY-MM format'),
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
  getInsights
);

module.exports = router;
