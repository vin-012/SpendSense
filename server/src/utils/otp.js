const crypto = require('crypto');
const env = require('../config/env');
const AppError = require('./AppError');

const OTP_PATTERN = /^\d{6}$/;

function getOtpSecret() {
  const secret = typeof env.otpSecret === 'string' ? env.otpSecret.trim() : '';
  if (!secret) {
    throw new AppError('Email verification is temporarily unavailable.', 503);
  }
  return secret;
}

/**
 * Generates a cryptographically secure 6-digit numeric OTP string.
 */
function generateOtp() {
  return String(crypto.randomInt(100000, 1000000));
}

/**
 * Computes an HMAC-SHA256 digest binding the OTP to its normalized email address.
 */
function hashOtp(email, otp) {
  const secret = getOtpSecret();
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalizedEmail) {
    throw new AppError('Email is required to generate verification hash.', 400);
  }
  if (!OTP_PATTERN.test(String(otp))) {
    throw new AppError('OTP must be a 6-digit code.', 400);
  }

  return crypto
    .createHmac('sha256', secret)
    .update(`${normalizedEmail}:${String(otp)}`)
    .digest('hex');
}

/**
 * Verifies a candidate OTP against a stored email-bound HMAC-SHA256 hash
 * using constant-time comparison. Fails safely if OTP_SECRET is missing.
 */
function verifyOtpHash(email, candidateOtp, storedHash) {
  // Always ensure secret is configured even before checking candidate format.
  getOtpSecret();

  if (typeof storedHash !== 'string' || !storedHash) {
    return false;
  }

  const candidate = String(candidateOtp || '').trim();
  if (!OTP_PATTERN.test(candidate)) {
    return false;
  }

  const expectedHex = hashOtp(email, candidate);
  if (!/^[a-f0-9]+$/i.test(storedHash) || storedHash.length !== expectedHex.length) {
    return false;
  }

  const expectedBuffer = Buffer.from(expectedHex, 'hex');
  const storedBuffer = Buffer.from(storedHash, 'hex');
  if (expectedBuffer.length !== storedBuffer.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuffer, storedBuffer);
}

module.exports = {
  OTP_PATTERN,
  generateOtp,
  hashOtp,
  verifyOtpHash,
};
