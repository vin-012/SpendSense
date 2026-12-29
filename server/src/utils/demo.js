const env = require('../config/env');

function normalizeEmail(email) {
  if (typeof email !== 'string') return '';
  return email.trim().toLowerCase();
}

/**
 * Checks whether an email address matches the configured reserved demo email.
 * Returns false safely when DEMO_EMAIL is not configured.
 */
function isDemoEmail(email) {
  const reserved = normalizeEmail(env.demoEmail);
  if (!reserved) return false;
  return normalizeEmail(email) === reserved;
}

/**
 * Identifies the demo account strictly from an authenticated database user object.
 * Never trusts client-supplied flags such as req.body.isDemo.
 */
function isDemoUser(user) {
  if (!user || typeof user.email !== 'string') return false;
  return isDemoEmail(user.email);
}

module.exports = { normalizeEmail, isDemoEmail, isDemoUser };
