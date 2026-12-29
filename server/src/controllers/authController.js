const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const User = require('../models/User');
const PendingVerification = require('../models/PendingVerification');
const AppError = require('../utils/AppError');
const asyncHandler = require('../utils/asyncHandler');
const { isDemoEmail, isDemoUser } = require('../utils/demo');
const {
  parseAndValidateRegistrationEmail,
  canonicalizeForLogin,
} = require('../utils/emailValidation');
const { generateOtp, hashOtp, verifyOtpHash } = require('../utils/otp');
const { sendOtpEmail } = require('../utils/emailService');
const { verifyFirebaseIdToken } = require('../config/firebaseAdmin');
const { normalizeCurrencyCode, isSupportedCurrency } = require('../constants/currencies');

const GENERIC_RESEND_MESSAGE =
  'If a pending registration exists for this email, a new verification code has been sent.';

function signToken(userId) {
  return jwt.sign({ id: userId }, env.jwtSecret, { expiresIn: env.jwtExpiresIn });
}

function getRetryAfterSeconds(dateValue) {
  return Math.max(1, Math.ceil((new Date(dateValue).getTime() - Date.now()) / 1000));
}

function buildCooldownError(resendAvailableAt) {
  const retryAfterSeconds = getRetryAfterSeconds(resendAvailableAt);
  return new AppError(
    `Please wait ${retryAfterSeconds} seconds before requesting a new verification code.`,
    429,
    [{ field: 'resend', message: `Retry after ${retryAfterSeconds} seconds`, retryAfterSeconds }]
  );
}

const register = asyncHandler(async (req, res) => {
  const { name, email, password, currency } = req.body;

  // Reject reserved demo email first with HTTP 403 before Gmail-domain validation.
  if (isDemoEmail(email)) {
    throw new AppError('This email address is reserved and cannot be registered.', 403);
  }

  const { deliveryEmail, canonicalEmail } = parseAndValidateRegistrationEmail(email);

  const existingUser = await User.findOne({ email: canonicalEmail });
  if (existingUser) {
    throw new AppError('An account with this email already exists.', 409);
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + env.otpTtlMinutes * 60 * 1000);
  const resendAvailableAt = new Date(now.getTime() + env.otpResendCooldownSeconds * 1000);
  const salt = await bcrypt.genSalt(10);
  const passwordHash = await bcrypt.hash(password, salt);
  const otp = generateOtp();
  const otpHash = hashOtp(canonicalEmail, otp);

  const pendingPayload = {
    email: canonicalEmail,
    deliveryEmail,
    name: name.trim(),
    passwordHash,
    currency: currency ? normalizeCurrencyCode(currency) : 'USD',
    otpHash,
    expiresAt,
    resendAvailableAt,
    attempts: 0,
    maxAttempts: env.otpMaxAttempts,
  };

  let createdNewPending = false;
  let previousPending = null;
  let pendingRecord = null;

  const existingPending = await PendingVerification.findOne({ email: canonicalEmail });
  if (!existingPending) {
    try {
      pendingRecord = await PendingVerification.create(pendingPayload);
      createdNewPending = true;
    } catch (err) {
      if (err.code !== 11000) throw err;
      const raced = await PendingVerification.findOne({ email: canonicalEmail });
      if (raced && raced.resendAvailableAt.getTime() > Date.now()) {
        throw buildCooldownError(raced.resendAvailableAt);
      }
      throw new AppError('Please retry your registration in a moment.', 429);
    }
  } else {
    if (
      existingPending.expiresAt.getTime() > now.getTime() &&
      existingPending.resendAvailableAt.getTime() > now.getTime()
    ) {
      throw buildCooldownError(existingPending.resendAvailableAt);
    }

    previousPending = await PendingVerification.findOneAndUpdate(
      {
        email: canonicalEmail,
        $or: [{ expiresAt: { $lte: now } }, { resendAvailableAt: { $lte: now } }],
      },
      { $set: pendingPayload },
      { new: false }
    );

    if (!previousPending) {
      const current = await PendingVerification.findOne({ email: canonicalEmail });
      if (current && current.resendAvailableAt.getTime() > Date.now()) {
        throw buildCooldownError(current.resendAvailableAt);
      }
      throw new AppError('Please retry your registration in a moment.', 429);
    }
    pendingRecord = previousPending;
  }

  try {
    await sendOtpEmail({
      to: deliveryEmail,
      name: pendingPayload.name,
      otp,
      expiresInMinutes: env.otpTtlMinutes,
    });
  } catch (err) {
    if (createdNewPending && pendingRecord) {
      await PendingVerification.deleteOne({ _id: pendingRecord._id, otpHash });
    } else if (previousPending) {
      await PendingVerification.updateOne(
        { _id: previousPending._id, otpHash },
        {
          $set: {
            deliveryEmail: previousPending.deliveryEmail,
            name: previousPending.name,
            passwordHash: previousPending.passwordHash,
            currency: previousPending.currency,
            otpHash: previousPending.otpHash,
            expiresAt: previousPending.expiresAt,
            resendAvailableAt: previousPending.resendAvailableAt,
            attempts: previousPending.attempts,
            maxAttempts: previousPending.maxAttempts,
          },
        }
      );
    }
    throw err;
  }

  res.status(202).json({
    success: true,
    message: 'Verification code sent to your Gmail address.',
    data: {
      email: deliveryEmail,
      expiresInSeconds: env.otpTtlMinutes * 60,
      resendAfterSeconds: env.otpResendCooldownSeconds,
    },
  });
});

const verifyOtp = asyncHandler(async (req, res) => {
  const { email, otp } = req.body;
  const canonicalEmail = canonicalizeForLogin(email);

  const pending = await PendingVerification.findOne({ email: canonicalEmail });
  if (!pending) {
    throw new AppError('Invalid or expired verification code.', 400);
  }

  const now = new Date();
  if (pending.expiresAt.getTime() <= now.getTime()) {
    await PendingVerification.deleteOne({ _id: pending._id });
    throw new AppError('Verification code has expired. Please request a new code.', 400);
  }

  // Atomically reserve an attempt slot to prevent parallel brute-force bypasses.
  const reserved = await PendingVerification.findOneAndUpdate(
    {
      _id: pending._id,
      expiresAt: { $gt: now },
      attempts: { $lt: pending.maxAttempts },
    },
    { $inc: { attempts: 1 } },
    { new: true }
  );

  if (!reserved) {
    const latest = await PendingVerification.findById(pending._id);
    if (!latest || latest.expiresAt.getTime() <= Date.now()) {
      if (latest) await PendingVerification.deleteOne({ _id: latest._id });
      throw new AppError('Verification code has expired. Please request a new code.', 400);
    }
    throw new AppError(
      'Maximum verification attempts exceeded. Please request a new code.',
      429
    );
  }

  const isMatch = verifyOtpHash(canonicalEmail, otp, reserved.otpHash);
  if (!isMatch) {
    if (reserved.attempts >= reserved.maxAttempts) {
      throw new AppError(
        'Maximum verification attempts exceeded. Please request a new code.',
        429
      );
    }
    const remaining = reserved.maxAttempts - reserved.attempts;
    throw new AppError(
      `Invalid verification code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`,
      400
    );
  }

  // Atomically consume the pending record so concurrent valid requests cannot double-create.
  const consumed = await PendingVerification.findOneAndDelete({
    _id: reserved._id,
    otpHash: reserved.otpHash,
  });

  if (!consumed) {
    throw new AppError('Invalid or expired verification code.', 400);
  }

  let createdUser;
  try {
    // insertMany skips pre('save') so the existing bcrypt passwordHash is not double-hashed.
    [createdUser] = await User.insertMany([
      {
        name: consumed.name,
        email: consumed.email,
        password: consumed.passwordHash,
        currency: consumed.currency,
      },
    ]);
  } catch (err) {
    const isDuplicate =
      err.code === 11000 ||
      (Array.isArray(err.writeErrors) && err.writeErrors.some((item) => item.code === 11000));
    if (isDuplicate) {
      throw new AppError('An account with this email already exists.', 409);
    }
    throw err;
  }

  const token = signToken(createdUser._id);

  res.status(201).json({
    success: true,
    data: {
      token,
      user: createdUser.toJSON(),
    },
  });
});

const resendOtp = asyncHandler(async (req, res) => {
  const { email } = req.body;
  const canonicalEmail = canonicalizeForLogin(email);

  const existing = await PendingVerification.findOne({ email: canonicalEmail });
  if (!existing) {
    // Avoid disclosing whether an email has an existing or pending account.
    return res.json({
      success: true,
      message: GENERIC_RESEND_MESSAGE,
      data: {
        expiresInSeconds: env.otpTtlMinutes * 60,
        resendAfterSeconds: env.otpResendCooldownSeconds,
      },
    });
  }

  const now = new Date();
  const newOtp = generateOtp();
  const newOtpHash = hashOtp(canonicalEmail, newOtp);
  const newExpiresAt = new Date(now.getTime() + env.otpTtlMinutes * 60 * 1000);
  const newResendAt = new Date(now.getTime() + env.otpResendCooldownSeconds * 1000);

  // Atomically claim the resend slot only if the cooldown period has elapsed.
  const previousPending = await PendingVerification.findOneAndUpdate(
    {
      email: canonicalEmail,
      resendAvailableAt: { $lte: now },
    },
    {
      $set: {
        otpHash: newOtpHash,
        expiresAt: newExpiresAt,
        resendAvailableAt: newResendAt,
        attempts: 0,
        maxAttempts: env.otpMaxAttempts,
      },
    },
    { new: false }
  );

  if (!previousPending) {
    const current = await PendingVerification.findOne({ email: canonicalEmail });
    if (!current) {
      return res.json({
        success: true,
        message: GENERIC_RESEND_MESSAGE,
        data: {
          expiresInSeconds: env.otpTtlMinutes * 60,
          resendAfterSeconds: env.otpResendCooldownSeconds,
        },
      });
    }
    throw buildCooldownError(current.resendAvailableAt);
  }

  try {
    await sendOtpEmail({
      to: previousPending.deliveryEmail,
      name: previousPending.name,
      otp: newOtp,
      expiresInMinutes: env.otpTtlMinutes,
    });
  } catch (err) {
    // Roll back only if our write is still active so previously valid OTPs stay intact.
    await PendingVerification.updateOne(
      { _id: previousPending._id, otpHash: newOtpHash },
      {
        $set: {
          otpHash: previousPending.otpHash,
          expiresAt: previousPending.expiresAt,
          resendAvailableAt: previousPending.resendAvailableAt,
          attempts: previousPending.attempts,
          maxAttempts: previousPending.maxAttempts,
        },
      }
    );
    throw err;
  }

  return res.json({
    success: true,
    message: GENERIC_RESEND_MESSAGE,
    data: {
      expiresInSeconds: env.otpTtlMinutes * 60,
      resendAfterSeconds: env.otpResendCooldownSeconds,
    },
  });
});

const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;
  const lookupEmail = canonicalizeForLogin(email);

  const user = await User.findOne({ email: lookupEmail }).select('+password');
  if (!user) {
    throw new AppError('Invalid email or password.', 401);
  }

  const isMatch = await user.comparePassword(password);
  if (!isMatch) {
    throw new AppError('Invalid email or password.', 401);
  }

  const token = signToken(user._id);

  res.json({
    success: true,
    data: {
      token,
      user: user.toJSON(),
    },
  });
});

const getMe = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: {
      user: req.user,
    },
  });
});

const updateProfile = asyncHandler(async (req, res) => {
  if (isDemoUser(req.user) && req.body.name !== undefined) {
    throw new AppError('Demo account profile name cannot be changed.', 403);
  }

  const updates = {};
  if (req.body.name !== undefined) updates.name = req.body.name;
  if (req.body.currency !== undefined) {
    updates.currency = normalizeCurrencyCode(req.body.currency);
  }

  const user = await User.findByIdAndUpdate(req.user._id, updates, {
    new: true,
    runValidators: true,
  });

  res.json({
    success: true,
    data: { user },
  });
});

const firebaseSession = asyncHandler(async (req, res) => {
  const authHeader = req.headers.authorization;
  const bearerToken =
    authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const idToken = (req.body?.idToken || bearerToken || '').trim();

  const decoded = await verifyFirebaseIdToken(idToken);
  if (!decoded || !decoded.uid || !decoded.email) {
    throw new AppError('Invalid Firebase authentication token.', 401);
  }

  // Strictly block MongoDB account creation/activation until Firebase confirms email verification.
  if (decoded.email_verified !== true) {
    throw new AppError(
      'Please verify your email address using the link sent to your inbox before continuing.',
      403
    );
  }

  if (isDemoEmail(decoded.email)) {
    throw new AppError('This email address is reserved and cannot be registered via Firebase.', 403);
  }

  const canonicalEmail = canonicalizeForLogin(decoded.email);

  let user = await User.findOne({
    $or: [{ firebaseUid: decoded.uid }, { email: canonicalEmail }],
  });

  let statusCode = 200;
  if (user) {
    if (!user.firebaseUid) {
      user.firebaseUid = decoded.uid;
      await user.save();
    }
  } else {
    const requestedName =
      typeof req.body?.name === 'string' && req.body.name.trim().length >= 2
        ? req.body.name.trim().slice(0, 80)
        : typeof decoded.name === 'string' && decoded.name.trim().length >= 2
          ? decoded.name.trim().slice(0, 80)
          : canonicalEmail.split('@')[0].slice(0, 80).padEnd(2, '_');
    const requestedCurrency = normalizeCurrencyCode(req.body?.currency);
    const safeCurrency = isSupportedCurrency(requestedCurrency) ? requestedCurrency : 'USD';
    // Populate required password schema field with a random unusable password (hashed by pre-save hook).
    const unusableRandomPassword = crypto.randomBytes(32).toString('hex');

    user = await User.create({
      name: requestedName,
      email: canonicalEmail,
      password: unusableRandomPassword,
      currency: safeCurrency,
      firebaseUid: decoded.uid,
    });
    statusCode = 201;
  }

  const token = signToken(user._id);

  res.status(statusCode).json({
    success: true,
    data: {
      token,
      user: user.toJSON(),
    },
  });
});

module.exports = {
  register,
  verifyOtp,
  resendOtp,
  firebaseSession,
  login,
  getMe,
  updateProfile,
};
