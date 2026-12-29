const {
  normalizeCurrencyCode,
  isSupportedCurrency,
} = require('../constants/currencies');
const { convertAmount } = require('../services/exchangeRateService');

function normalizeRecordCurrency(code) {
  const normalized = normalizeCurrencyCode(code);
  return normalized || null;
}

function serializeWithCurrency(doc) {
  if (!doc) return doc;
  const plain = typeof doc.toJSON === 'function' ? doc.toJSON() : { ...doc };
  plain.currency = normalizeRecordCurrency(plain.currency);
  return plain;
}

function hasUsableRates(rateInfo) {
  return Boolean(rateInfo && rateInfo.available && rateInfo.rates);
}

/**
 * Sums currency-grouped buckets into targetCurrency using the canonical F1 convertAmount() helper.
 * Never mixes raw currencies, never fabricates rates, and excludes legacy (null) or unsupported buckets.
 */
function sumBucketsToTarget(buckets, targetCurrency, rateInfo) {
  const target = normalizeRecordCurrency(targetCurrency);
  const canTarget = Boolean(target && isSupportedCurrency(target));
  const usableRates = hasUsableRates(rateInfo);

  let total = 0;
  let convertedCount = 0;
  let excludedLegacyCount = 0;
  let excludedUnsupportedCount = 0;
  let unavailable = !canTarget && buckets.some((b) => (b.count || 1) > 0 && normalizeRecordCurrency(b.currency) !== target);
  let usedStaleRates = false;

  for (const bucket of buckets) {
    const rawAmount = Number(bucket.amount ?? bucket.total ?? 0);
    const bucketCount = Number(bucket.count ?? 0);
    const from = normalizeRecordCurrency(bucket.currency);

    if (!from) {
      excludedLegacyCount += bucketCount || 1;
      continue;
    }

    if (!isSupportedCurrency(from)) {
      excludedUnsupportedCount += bucketCount || 1;
      continue;
    }

    if (!canTarget) {
      if (from === target) {
        total += rawAmount;
        convertedCount += bucketCount || 1;
      } else {
        unavailable = true;
      }
      continue;
    }

    if (from === target) {
      total += rawAmount;
      convertedCount += bucketCount || 1;
      continue;
    }

    if (!usableRates) {
      unavailable = true;
      continue;
    }

    try {
      total += convertAmount(rawAmount, from, target, rateInfo.rates);
      convertedCount += bucketCount || 1;
      if (rateInfo.isStale) {
        usedStaleRates = true;
      }
    } catch {
      unavailable = true;
    }
  }

  return {
    total: unavailable ? null : total,
    convertedCount,
    excludedLegacyCount,
    excludedUnsupportedCount,
    unavailable,
    usedStaleRates,
  };
}

/**
 * Converts a single known amount using the canonical F1 convertAmount() helper.
 */
function convertSingleValue(amount, fromCurrency, targetCurrency, rateInfo) {
  const numericAmount = Number(amount);
  const from = normalizeRecordCurrency(fromCurrency);
  const target = normalizeRecordCurrency(targetCurrency);

  if (!from) {
    return { value: null, status: 'legacy_unspecified' };
  }
  if (!isSupportedCurrency(from)) {
    return { value: null, status: 'unsupported_currency' };
  }
  if (!target || !isSupportedCurrency(target)) {
    if (from === target && Number.isFinite(numericAmount)) {
      return { value: numericAmount, status: 'same_currency' };
    }
    return { value: null, status: target ? 'unsupported_currency' : 'unavailable' };
  }
  if (from === target) {
    return { value: numericAmount, status: 'same_currency' };
  }
  if (!hasUsableRates(rateInfo)) {
    return { value: null, status: 'unavailable' };
  }

  try {
    return {
      value: convertAmount(numericAmount, from, target, rateInfo.rates),
      status: rateInfo.isStale ? 'converted_stale' : 'converted',
    };
  } catch {
    return { value: null, status: 'unavailable' };
  }
}

module.exports = {
  normalizeRecordCurrency,
  serializeWithCurrency,
  hasUsableRates,
  sumBucketsToTarget,
  convertSingleValue,
};
