const AppError = require('./AppError');

const GMAIL_DOMAIN = 'gmail.com';
const MAX_EMAIL_LENGTH = 254;
const MAX_LOCAL_LENGTH = 64;
const GMAIL_BASE_PATTERN = /^[a-z0-9.]+$/;
const GMAIL_TAG_PATTERN = /^[a-z0-9._-]+$/;

/**
 * Validates that a registration email is a genuine @gmail.com address
 * (rejecting non-Gmail domains, googlemail.com, subdomains, and lookalikes).
 * Returns the trimmed lowercase delivery address and canonical duplicate-prevention address.
 */
function parseAndValidateRegistrationEmail(rawEmail) {
  if (typeof rawEmail !== 'string') {
    throw new AppError('Please provide a valid @gmail.com email address.', 400);
  }

  const normalized = rawEmail.trim().toLowerCase();
  if (!normalized || normalized.length > MAX_EMAIL_LENGTH) {
    throw new AppError('Please provide a valid @gmail.com email address.', 400);
  }

  const parts = normalized.split('@');
  if (parts.length !== 2) {
    throw new AppError('Please provide a valid @gmail.com email address.', 400);
  }

  const [localPart, domain] = parts;
  if (domain !== GMAIL_DOMAIN) {
    throw new AppError('Only genuine @gmail.com addresses are allowed for registration.', 400);
  }

  if (!localPart || localPart.length > MAX_LOCAL_LENGTH) {
    throw new AppError('Please provide a valid @gmail.com email address.', 400);
  }

  const plusIndex = localPart.indexOf('+');
  const basePart = plusIndex === -1 ? localPart : localPart.slice(0, plusIndex);
  const tagPart = plusIndex === -1 ? '' : localPart.slice(plusIndex + 1);

  if (
    !basePart ||
    basePart.startsWith('.') ||
    basePart.endsWith('.') ||
    basePart.includes('..') ||
    !GMAIL_BASE_PATTERN.test(basePart)
  ) {
    throw new AppError('Please provide a valid @gmail.com email address.', 400);
  }

  if (plusIndex !== -1 && (!tagPart || !GMAIL_TAG_PATTERN.test(tagPart))) {
    throw new AppError('Please provide a valid @gmail.com email address.', 400);
  }

  const canonicalLocal = basePart.replace(/\./g, '');
  if (!canonicalLocal) {
    throw new AppError('Please provide a valid @gmail.com email address.', 400);
  }

  return {
    deliveryEmail: normalized,
    canonicalEmail: `${canonicalLocal}@${GMAIL_DOMAIN}`,
  };
}

/**
 * Canonicalizes @gmail.com addresses for login lookup while leaving
 * non-Gmail addresses (including the reserved demo account and legacy users) unchanged
 * apart from trimming and lowercasing.
 */
function canonicalizeForLogin(rawEmail) {
  if (typeof rawEmail !== 'string') return '';
  const normalized = rawEmail.trim().toLowerCase();
  const parts = normalized.split('@');
  if (parts.length !== 2 || parts[1] !== GMAIL_DOMAIN) {
    return normalized;
  }

  const basePart = parts[0].split('+')[0];
  const canonicalLocal = basePart.replace(/\./g, '');
  if (!canonicalLocal) return normalized;

  return `${canonicalLocal}@${GMAIL_DOMAIN}`;
}

module.exports = {
  GMAIL_DOMAIN,
  parseAndValidateRegistrationEmail,
  canonicalizeForLogin,
};
