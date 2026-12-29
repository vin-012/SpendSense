const express = require('express');
const { protect } = require('../middleware/auth');
const asyncHandler = require('../utils/asyncHandler');
const { getLatestExchangeRates } = require('../services/exchangeRateService');

const router = express.Router();

router.use(protect);

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const data = await getLatestExchangeRates();
    res.json({
      success: true,
      data,
    });
  })
);

module.exports = router;
