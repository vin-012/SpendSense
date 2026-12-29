const { Resend } = require('resend');
const env = require('../config/env');
const AppError = require('./AppError');

let customClient = null;
let defaultClient = null;
let cachedApiKey = '';

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeErrorMessage(rawMessage) {
  const cleaned = String(rawMessage || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[redacted-email]')
    .replace(/\bre_[A-Za-z0-9_-]{8,}\b/g, '[redacted-key]')
    .replace(/\bBearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]')
    .trim();
  return cleaned.length > 240 ? `${cleaned.slice(0, 240)}...` : cleaned;
}

function logResendFailure(phase, errorLike) {
  const name = errorLike?.name ? String(errorLike.name) : 'UnknownError';
  const statusCode =
    errorLike?.statusCode ?? errorLike?.status ?? errorLike?.code ?? null;
  const message = sanitizeErrorMessage(errorLike?.message || '');
  console.error('[emailService] Resend failure', {
    phase,
    name,
    statusCode,
    message,
  });
}

function createEmailGatewayError() {
  const err = new AppError('Unable to send verification email. Please try again later.', 502);
  err._alreadyLogged = true;
  return err;
}

/**
 * Allows tests to inject a mock Resend client without altering production behavior.
 */
function setEmailClient(client) {
  customClient = client;
}

function getResendClient() {
  if (customClient) return customClient;

  if (!env.resendApiKey || !env.emailFrom) {
    throw new AppError('Email delivery service is temporarily unavailable.', 503);
  }

  if (!defaultClient || cachedApiKey !== env.resendApiKey) {
    defaultClient = new Resend(env.resendApiKey);
    cachedApiKey = env.resendApiKey;
  }

  return defaultClient;
}

/**
 * Sends a 6-digit verification OTP email through Resend's HTTPS API.
 * Never logs OTPs, API keys, or secrets.
 */
async function sendOtpEmail({ to, name, otp, expiresInMinutes = env.otpTtlMinutes }) {
  if (!to || !otp) {
    throw new AppError('Verification email recipient and code are required.', 400);
  }

  if (!customClient && !env.emailFrom) {
    throw new AppError('Email delivery service is temporarily unavailable.', 503);
  }

  const client = getResendClient();
  const safeName = escapeHtml(name || 'there');
  const minutes = Number(expiresInMinutes) || 10;
  const subject = 'Verify your SpendSense account';

  const text = [
    `Hi ${name || 'there'},`,
    '',
    `Your SpendSense verification code is: ${otp}`,
    '',
    `This code expires in ${minutes} minutes.`,
    'If you did not request this account, you can safely ignore this email.',
  ].join('\n');

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #0f172a;">
      <h2 style="margin: 0 0 12px; font-size: 20px;">Verify your SpendSense account</h2>
      <p style="margin: 0 0 16px; color: #475569;">Hi ${safeName},</p>
      <p style="margin: 0 0 16px; color: #475569;">Enter the verification code below to finish creating your account:</p>
      <div style="font-size: 28px; font-weight: 700; letter-spacing: 6px; padding: 14px 18px; background: #eef2ff; color: #4f46e5; border-radius: 10px; text-align: center; margin: 0 0 16px;">
        ${escapeHtml(otp)}
      </div>
      <p style="margin: 0 0 8px; font-size: 13px; color: #64748b;">This code expires in ${escapeHtml(minutes)} minutes.</p>
      <p style="margin: 0; font-size: 13px; color: #64748b;">If you did not request this account, you can safely ignore this email.</p>
    </div>
  `;

  try {
    const result = await client.emails.send({
      from: env.emailFrom || 'SpendSense <noreply@example.com>',
      to,
      subject,
      text,
      html,
    });

    if (result?.error) {
      logResendFailure('api_error', result.error);
      throw createEmailGatewayError();
    }

    return result?.data || { sent: true };
  } catch (err) {
    if (err instanceof AppError) {
      throw err;
    }
    logResendFailure('sdk_exception', err);
    throw createEmailGatewayError();
  }
}

module.exports = {
  sendOtpEmail,
  setEmailClient,
};
