const ExchangeRate = require('../models/ExchangeRate');
const AppError = require('../utils/AppError');
const {
  BASE_EXCHANGE_CURRENCY,
  isSupportedCurrency,
  normalizeCurrencyCode,
} = require('../constants/currencies');

const PRIMARY_PROVIDER_URL = 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR,EUR';
const SECONDARY_PROVIDER_URL = 'https://open.er-api.com/v6/latest/USD';

const REQUEST_TIMEOUT_MS = 5000;
// Check providers at most once every 6 hours for fresh daily reference rates.
const REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;
// Cached rates older than 36 hours without a successful refresh are marked stale.
const STALE_THRESHOLD_MS = 36 * 60 * 60 * 1000;
// After all providers fail, wait 3 minutes before retrying upstream requests.
const FAILURE_BACKOFF_MS = 3 * 60 * 1000;

const VALID_SOURCES = new Set(['frankfurter', 'open_er_api']);
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

let memoryCache = null;
let lastFailureAt = null;
let inFlightRefresh = null;
let customFetch = null;

function setFetchImpl(fn) {
  customFetch = fn;
}

function resetExchangeRateCache() {
  memoryCache = null;
  lastFailureAt = null;
  inFlightRefresh = null;
}

function isPositiveFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isStrictDateOnly(rawDate) {
  if (typeof rawDate !== 'string') return false;
  const trimmed = rawDate.trim();
  if (!DATE_ONLY_PATTERN.test(trimmed)) return false;
  const [y, m, d] = trimmed.split('-').map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d));
  return (
    probe.getUTCFullYear() === y &&
    probe.getUTCMonth() === m - 1 &&
    probe.getUTCDate() === d
  );
}

function extractValidDateOnly(rawDate) {
  if (typeof rawDate !== 'string') return null;
  const trimmed = rawDate.trim();
  if (DATE_ONLY_PATTERN.test(trimmed)) {
    return isStrictDateOnly(trimmed) ? trimmed : null;
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  const y = parsed.getUTCFullYear();
  const m = String(parsed.getUTCMonth() + 1).padStart(2, '0');
  const d = String(parsed.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function validateProviderPayload(payload, source) {
  if (!VALID_SOURCES.has(source)) {
    throw new Error(`Unsupported exchange rate provider: ${source}`);
  }

  if (!payload || typeof payload !== 'object' || !payload.rates || typeof payload.rates !== 'object') {
    throw new Error(`Invalid response payload from ${source}`);
  }

  let asOfDate = null;
  if (source === 'frankfurter') {
    if (payload.base !== BASE_EXCHANGE_CURRENCY) {
      throw new Error(`Provider ${source} returned unexpected base currency`);
    }
    if (typeof payload.date !== 'string' || !isStrictDateOnly(payload.date)) {
      throw new Error(`Provider ${source} returned missing or invalid rate publication date`);
    }
    asOfDate = payload.date.trim();
  } else if (source === 'open_er_api') {
    if (payload.result !== 'success') {
      throw new Error(`Provider ${source} returned unsuccessful result`);
    }
    if (payload.base_code !== BASE_EXCHANGE_CURRENCY) {
      throw new Error(`Provider ${source} returned unexpected base currency`);
    }
    asOfDate = extractValidDateOnly(payload.time_last_update_utc);
    if (!asOfDate) {
      throw new Error(`Provider ${source} returned missing or invalid rate publication date`);
    }
  }

  // Require actual JSON numbers so booleans, empty strings, or null cannot coerce to valid rates.
  const inr = payload.rates.INR;
  const eur = payload.rates.EUR;

  if (!isPositiveFiniteNumber(inr) || !isPositiveFiniteNumber(eur)) {
    throw new Error(`Provider ${source} returned missing or invalid INR/EUR rates`);
  }

  return {
    baseCurrency: BASE_EXCHANGE_CURRENCY,
    rates: {
      USD: 1,
      INR: inr,
      EUR: eur,
    },
    asOfDate,
    source,
    lastCheckedAt: new Date(),
  };
}

async function fetchJsonWithTimeout(url, timeoutMs = REQUEST_TIMEOUT_MS) {
  const fetchFn = customFetch || globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new Error('Fetch implementation is unavailable');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(url, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response || !response.ok) {
      throw new Error(`Provider responded with HTTP ${response?.status || 'unknown'}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchFromProviders() {
  const providers = [
    { source: 'frankfurter', url: PRIMARY_PROVIDER_URL },
    { source: 'open_er_api', url: SECONDARY_PROVIDER_URL },
  ];

  for (const provider of providers) {
    try {
      const payload = await fetchJsonWithTimeout(provider.url);
      return validateProviderPayload(payload, provider.source);
    } catch {
      // Try next provider without logging secrets or exposing raw upstream errors.
    }
  }

  return null;
}

function buildRatesResponse(entry, { isStale, status }) {
  if (!entry || !entry.rates) {
    return {
      baseCurrency: BASE_EXCHANGE_CURRENCY,
      rates: null,
      pairs: null,
      asOfDate: null,
      lastCheckedAt: null,
      source: null,
      isStale: true,
      available: false,
      status: 'unavailable',
    };
  }

  const usdToInr = entry.rates.INR;
  const eurToInr = entry.rates.INR / entry.rates.EUR;

  return {
    baseCurrency: BASE_EXCHANGE_CURRENCY,
    rates: {
      USD: entry.rates.USD,
      INR: entry.rates.INR,
      EUR: entry.rates.EUR,
    },
    pairs: {
      usdToInr,
      eurToInr,
    },
    asOfDate: entry.asOfDate,
    lastCheckedAt:
      entry.lastCheckedAt instanceof Date
        ? entry.lastCheckedAt.toISOString()
        : new Date(entry.lastCheckedAt).toISOString(),
    source: entry.source,
    isStale: Boolean(isStale),
    available: true,
    status,
  };
}

async function readCachedFromDb() {
  try {
    const doc = await ExchangeRate.findOne({ baseCurrency: BASE_EXCHANGE_CURRENCY }).lean();
    if (!doc) return null;
    if (
      !doc.rates ||
      !VALID_SOURCES.has(doc.source) ||
      !isPositiveFiniteNumber(doc.rates.INR) ||
      !isPositiveFiniteNumber(doc.rates.EUR) ||
      !isStrictDateOnly(doc.asOfDate)
    ) {
      return null;
    }
    const checkedDate = new Date(doc.lastCheckedAt);
    if (!Number.isFinite(checkedDate.getTime())) {
      return null;
    }
    return {
      baseCurrency: BASE_EXCHANGE_CURRENCY,
      rates: {
        USD: 1,
        INR: doc.rates.INR,
        EUR: doc.rates.EUR,
      },
      asOfDate: doc.asOfDate,
      source: doc.source,
      lastCheckedAt: checkedDate,
    };
  } catch {
    return null;
  }
}

async function persistCacheToDb(entry) {
  try {
    await ExchangeRate.findOneAndUpdate(
      { baseCurrency: BASE_EXCHANGE_CURRENCY },
      {
        $set: {
          rates: entry.rates,
          asOfDate: entry.asOfDate,
          source: entry.source,
          lastCheckedAt: entry.lastCheckedAt,
        },
      },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
    );
  } catch {
    // Keep serving the valid in-memory entry even if DB cache persistence fails transiently.
  }
}

function isFreshCheck(entry, nowMs = Date.now()) {
  if (!entry || !entry.lastCheckedAt) return false;
  const checkedMs = new Date(entry.lastCheckedAt).getTime();
  if (!Number.isFinite(checkedMs)) return false;
  return nowMs - checkedMs < REFRESH_INTERVAL_MS;
}

function isPastStaleThreshold(entry, nowMs = Date.now()) {
  if (!entry || !entry.lastCheckedAt) return true;
  const checkedMs = new Date(entry.lastCheckedAt).getTime();
  if (!Number.isFinite(checkedMs)) return true;
  return nowMs - checkedMs >= STALE_THRESHOLD_MS;
}

function isInFailureBackoff(nowMs = Date.now()) {
  if (lastFailureAt === null) return false;
  return nowMs - lastFailureAt < FAILURE_BACKOFF_MS;
}

/**
 * Returns the latest valid daily reference rates without ever inventing fallback numbers.
 * Concurrent refreshes share one in-flight provider request and respect short failure backoff.
 */
async function getLatestExchangeRates({ forceRefresh = false } = {}) {
  const nowMs = Date.now();

  if (!forceRefresh && memoryCache && isFreshCheck(memoryCache, nowMs)) {
    const stale = isPastStaleThreshold(memoryCache, nowMs);
    return buildRatesResponse(memoryCache, { isStale: stale, status: stale ? 'stale' : 'available' });
  }

  let cachedEntry = memoryCache;
  if (!cachedEntry) {
    cachedEntry = await readCachedFromDb();
    if (cachedEntry) {
      memoryCache = cachedEntry;
      if (!forceRefresh && isFreshCheck(cachedEntry, nowMs)) {
        const stale = isPastStaleThreshold(cachedEntry, nowMs);
        return buildRatesResponse(cachedEntry, {
          isStale: stale,
          status: stale ? 'stale' : 'available',
        });
      }
    }
  }

  if (!forceRefresh && isInFailureBackoff(nowMs)) {
    if (cachedEntry) {
      return buildRatesResponse(cachedEntry, { isStale: true, status: 'stale' });
    }
    return buildRatesResponse(null, { isStale: true, status: 'unavailable' });
  }

  if (!inFlightRefresh) {
    inFlightRefresh = (async () => {
      try {
        const fresh = await fetchFromProviders();
        if (fresh) {
          lastFailureAt = null;
          memoryCache = fresh;
          await persistCacheToDb(fresh);
          return buildRatesResponse(fresh, { isStale: false, status: 'available' });
        }

        // Providers failed: record backoff and keep existing valid cache without updating lastCheckedAt.
        lastFailureAt = Date.now();
        if (cachedEntry) {
          return buildRatesResponse(cachedEntry, { isStale: true, status: 'stale' });
        }

        return buildRatesResponse(null, { isStale: true, status: 'unavailable' });
      } finally {
        inFlightRefresh = null;
      }
    })();
  }

  return inFlightRefresh;
}

/**
 * Converts an amount between INR, USD, and EUR using validated rates keyed to USD = 1.
 * Does NOT round intermediate values; callers should round only the final displayed/reported value.
 */
function convertAmount(amount, fromCurrency, toCurrency, rates) {
  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount)) {
    throw new AppError('Amount must be a valid finite number.', 400);
  }

  const from = normalizeCurrencyCode(fromCurrency);
  const to = normalizeCurrencyCode(toCurrency);

  if (!isSupportedCurrency(from) || !isSupportedCurrency(to)) {
    throw new AppError('Currency conversion supports only INR, USD, and EUR.', 400);
  }

  if (from === to) {
    return numericAmount;
  }

  if (
    !rates ||
    !isPositiveFiniteNumber(rates[from]) ||
    !isPositiveFiniteNumber(rates[to])
  ) {
    throw new AppError('Currency conversion is currently unavailable.', 503);
  }

  return numericAmount * (rates[to] / rates[from]);
}

module.exports = {
  PRIMARY_PROVIDER_URL,
  SECONDARY_PROVIDER_URL,
  REFRESH_INTERVAL_MS,
  STALE_THRESHOLD_MS,
  FAILURE_BACKOFF_MS,
  validateProviderPayload,
  extractValidDateOnly,
  getLatestExchangeRates,
  convertAmount,
  setFetchImpl,
  resetExchangeRateCache,
};
