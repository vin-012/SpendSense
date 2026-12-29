const SUPPORTED_CURRENCIES = ['INR', 'USD', 'EUR'];

const LEGACY_CURRENCIES = ['GBP'];

const ALL_KNOWN_CURRENCIES = [...SUPPORTED_CURRENCIES, ...LEGACY_CURRENCIES];

const CURRENCY_META = {
  INR: { code: 'INR', symbol: '₹', label: 'INR (₹)', name: 'Indian Rupee' },
  USD: { code: 'USD', symbol: '$', label: 'USD ($)', name: 'US Dollar' },
  EUR: { code: 'EUR', symbol: '€', label: 'EUR (€)', name: 'Euro' },
  // Legacy compatibility metadata (do not offer for new selections in future stages)
  GBP: { code: 'GBP', symbol: '£', label: 'GBP (£)', name: 'British Pound' },
};

const BASE_EXCHANGE_CURRENCY = 'USD';

function normalizeCurrencyCode(code) {
  if (typeof code !== 'string') return '';
  return code.trim().toUpperCase();
}

function isSupportedCurrency(code) {
  return SUPPORTED_CURRENCIES.includes(normalizeCurrencyCode(code));
}

function isLegacyCurrency(code) {
  return LEGACY_CURRENCIES.includes(normalizeCurrencyCode(code));
}

function isKnownCurrency(code) {
  return ALL_KNOWN_CURRENCIES.includes(normalizeCurrencyCode(code));
}

function getCurrencySymbol(code) {
  const normalized = normalizeCurrencyCode(code);
  return CURRENCY_META[normalized]?.symbol || '';
}

module.exports = {
  SUPPORTED_CURRENCIES,
  LEGACY_CURRENCIES,
  ALL_KNOWN_CURRENCIES,
  CURRENCY_META,
  BASE_EXCHANGE_CURRENCY,
  normalizeCurrencyCode,
  isSupportedCurrency,
  isLegacyCurrency,
  isKnownCurrency,
  getCurrencySymbol,
};
