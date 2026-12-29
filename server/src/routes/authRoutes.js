const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { body } = require('express-validator');
const {
  register,
  verifyOtp,
  resendOtp,
  firebaseSession,
  login,
  getMe,
  updateProfile,
} = require('../controllers/authController');
const { protect } = require('../middleware/auth');
const { handleValidation } = require('../middleware/validate');
const { SUPPORTED_CURRENCIES } = require('../constants/currencies');

function createAuthRateLimiter({ windowMs, max, message }) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: {
      success: false,
      message,
    },
  });
}

const registerLimiter = createAuthRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 25,
  message: 'Too many registration attempts. Please try again later.',
});

const verifyOtpLimiter = createAuthRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 40,
  message: 'Too many verification attempts. Please try again later.',
});

const resendOtpLimiter = createAuthRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: 'Too many verification resend requests. Please try again later.',
});

const loginLimiter = createAuthRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: 'Too many login attempts. Please try again later.',
});

const firebaseSessionLimiter = createAuthRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: 'Too many Firebase authentication attempts. Please try again later.',
});

const router = express.Router();

router.post(
  '/register',
  registerLimiter,
  [
    body('name').trim().isLength({ min: 2, max: 80 }).withMessage('Name must be 2–80 characters'),
    body('email').trim().isEmail().withMessage('Please provide a valid email address'),
    body('password')
      .isLength({ min: 8 })
      .withMessage('Password must be at least 8 characters')
      .matches(/\d/)
      .withMessage('Password must contain at least one number'),
    body('currency')
      .optional()
      .isString()
      .withMessage('Currency must be INR, USD, or EUR')
      .trim()
      .toUpperCase()
      .isIn(SUPPORTED_CURRENCIES)
      .withMessage('Currency must be INR, USD, or EUR'),
    handleValidation,
  ],
  register
);

router.post(
  '/verify-otp',
  verifyOtpLimiter,
  [
    body('email').trim().isEmail().withMessage('Please provide a valid email address'),
    body('otp').trim().matches(/^\d{6}$/).withMessage('OTP must be a 6-digit code'),
    handleValidation,
  ],
  verifyOtp
);

router.post(
  '/resend-otp',
  resendOtpLimiter,
  [
    body('email').trim().isEmail().withMessage('Please provide a valid email address'),
    handleValidation,
  ],
  resendOtp
);

router.post(
  '/firebase-session',
  firebaseSessionLimiter,
  [
    body('idToken').optional().isString().withMessage('idToken must be a string'),
    body('name')
      .optional()
      .trim()
      .isLength({ min: 2, max: 80 })
      .withMessage('Name must be 2–80 characters'),
    body('currency')
      .optional()
      .isString()
      .withMessage('Currency must be INR, USD, or EUR')
      .trim()
      .toUpperCase()
      .isIn(SUPPORTED_CURRENCIES)
      .withMessage('Currency must be INR, USD, or EUR'),
    handleValidation,
  ],
  firebaseSession
);

router.post(
  '/login',
  loginLimiter,
  [
    body('email').trim().isEmail().withMessage('Please provide a valid email address'),
    body('password').notEmpty().withMessage('Password is required'),
    handleValidation,
  ],
  login
);

router.get('/me', protect, getMe);

router.patch(
  '/me',
  protect,
  [
    body('name')
      .optional()
      .trim()
      .isLength({ min: 2, max: 80 })
      .withMessage('Name must be 2–80 characters'),
    body('currency')
      .optional()
      .isString()
      .withMessage('Currency must be INR, USD, or EUR')
      .trim()
      .toUpperCase()
      .isIn(SUPPORTED_CURRENCIES)
      .withMessage('Currency must be INR, USD, or EUR'),
    handleValidation,
  ],
  updateProfile
);

router.createAuthRateLimiter = createAuthRateLimiter;

module.exports = router;
