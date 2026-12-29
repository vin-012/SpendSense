export const SUPPORTED_CURRENCIES = [
  { code: 'INR', symbol: '₹', label: 'INR (₹)', name: 'Indian Rupee' },
  { code: 'USD', symbol: '$', label: 'USD ($)', name: 'US Dollar' },
  { code: 'EUR', symbol: '€', label: 'EUR (€)', name: 'Euro' },
];

export const SUPPORTED_CURRENCY_CODES = SUPPORTED_CURRENCIES.map((c) => c.code);

export const LEGACY_CURRENCIES = ['GBP'];

export const ALL_KNOWN_CURRENCY_CODES = [...SUPPORTED_CURRENCY_CODES, ...LEGACY_CURRENCIES];

export const CURRENCY_SYMBOLS = {
  INR: '₹',
  USD: '$',
  EUR: '€',
  GBP: '£',
};

export function normalizeCurrencyCode(code) {
  if (typeof code !== 'string') return '';
  return code.trim().toUpperCase();
}

export function isSupportedCurrency(code) {
  return SUPPORTED_CURRENCY_CODES.includes(normalizeCurrencyCode(code));
}

export function isLegacyCurrency(code) {
  return LEGACY_CURRENCIES.includes(normalizeCurrencyCode(code));
}

export function isKnownCurrency(code) {
  return ALL_KNOWN_CURRENCY_CODES.includes(normalizeCurrencyCode(code));
}

export function getCurrencySymbol(code) {
  return CURRENCY_SYMBOLS[normalizeCurrencyCode(code)] || '';
}
