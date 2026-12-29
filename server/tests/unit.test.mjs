import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { escapeCsvCell, toCsv } = require('../src/utils/csv');
const { computeBudgetStatus } = require('../src/utils/budget');
const {
  BUDGET_DURATION_TYPES,
  isValidMonth,
  getMonthDateRange,
  getRecentMonths,
  isValidDateString,
  addDaysToDateString,
  addMonthsClamped,
  getInclusiveDayCount,
  getMonthStringBounds,
  doDateRangesOverlap,
  computeBudgetEndDate,
  resolveBudgetPeriod,
  toInclusiveRangeBounds,
  buildDateRangeFromAnchor,
} = require('../src/utils/date');
const {
  SUPPORTED_CURRENCIES,
  LEGACY_CURRENCIES,
  isSupportedCurrency,
  isLegacyCurrency,
  isKnownCurrency,
  getCurrencySymbol,
} = require('../src/constants/currencies');
const {
  validateProviderPayload,
  convertAmount,
  getLatestExchangeRates,
  setFetchImpl,
  resetExchangeRateCache,
  PRIMARY_PROVIDER_URL,
  SECONDARY_PROVIDER_URL,
  FAILURE_BACKOFF_MS,
} = require('../src/services/exchangeRateService');
const ExchangeRate = require('../src/models/ExchangeRate');
const env = require('../src/config/env');
const { isDemoEmail, isDemoUser } = require('../src/utils/demo');
const {
  parseAndValidateRegistrationEmail,
  canonicalizeForLogin,
} = require('../src/utils/emailValidation');
const { generateOtp, hashOtp, verifyOtpHash } = require('../src/utils/otp');
const { sendOtpEmail, setEmailClient } = require('../src/utils/emailService');
const PendingVerification = require('../src/models/PendingVerification');
const {
  sumBucketsToTarget,
  convertSingleValue,
  serializeWithCurrency,
} = require('../src/utils/currencyMath');

describe('CSV utility', () => {
  it('escapes commas, quotes, and newlines safely', () => {
    expect(escapeCsvCell('Lunch, cafe')).toBe('"Lunch, cafe"');
    expect(escapeCsvCell('Note "urgent"')).toBe('"Note ""urgent"""');
    expect(escapeCsvCell('Line1\nLine2')).toBe('"Line1\nLine2"');
  });

  it('neutralizes spreadsheet formula injection', () => {
    expect(escapeCsvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(escapeCsvCell('+1+2')).toBe("'+1+2");
    expect(escapeCsvCell('-cmd')).toBe("'-cmd");
    expect(escapeCsvCell('@evil')).toBe("'@evil");
  });

  it('serializes rows to CSV with headers', () => {
    const csv = toCsv(
      [{ title: 'Coffee', amount: 4.5 }],
      [
        { label: 'Title', key: 'title' },
        { label: 'Amount', value: (r) => r.amount.toFixed(2) },
      ]
    );
    expect(csv).toBe('Title,Amount\r\nCoffee,4.50');
  });
});

describe('Budget status utility', () => {
  it('classifies spending as on_track below 80%', () => {
    const result = computeBudgetStatus(150, 300);
    expect(result.percentage).toBe(50);
    expect(result.remaining).toBe(150);
    expect(result.status).toBe('on_track');
  });

  it('classifies spending as warning between 80% and 99.9%', () => {
    const result = computeBudgetStatus(240, 300);
    expect(result.percentage).toBe(80);
    expect(result.status).toBe('warning');
  });

  it('classifies spending as exceeded at or above 100%', () => {
    const result = computeBudgetStatus(350, 300);
    expect(result.percentage).toBe(116.7);
    expect(result.remaining).toBe(-50);
    expect(result.status).toBe('exceeded');
  });
});

describe('Date utility', () => {
  it('validates YYYY-MM format strictly', () => {
    expect(isValidMonth('2026-04')).toBe(true);
    expect(isValidMonth('2026-13')).toBe(false);
    expect(isValidMonth('2026-00')).toBe(false);
    expect(isValidMonth('26-04')).toBe(false);
  });

  it('builds UTC inclusive start and exclusive end month bounds', () => {
    const { start, end } = getMonthDateRange('2026-12');
    expect(start.toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(end.toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });

  it('returns ordered recent months spanning year boundaries', () => {
    const months = getRecentMonths('2026-02', 4);
    expect(months.map((m) => m.key)).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
  });
});

describe('Demo identification utility', () => {
  it('matches reserved email case-insensitively and ignores whitespace', () => {
    const original = env.demoEmail;
    env.demoEmail = 'demo@reserved.test';
    try {
      expect(isDemoEmail('demo@reserved.test')).toBe(true);
      expect(isDemoEmail('  DEMO@RESERVED.TEST  ')).toBe(true);
      expect(isDemoEmail('other@reserved.test')).toBe(false);
    } finally {
      env.demoEmail = original;
    }
  });

  it('ignores spoofed client isDemo flags and matches authenticated user email', () => {
    const original = env.demoEmail;
    env.demoEmail = 'demo@reserved.test';
    try {
      expect(isDemoUser({ email: 'normal@example.com', isDemo: true })).toBe(false);
      expect(isDemoUser({ email: '  Demo@Reserved.Test ' })).toBe(true);
      expect(isDemoUser(null)).toBe(false);
    } finally {
      env.demoEmail = original;
    }
  });

  it('returns false safely when DEMO_EMAIL is missing', () => {
    const original = env.demoEmail;
    env.demoEmail = '';
    try {
      expect(isDemoEmail('')).toBe(false);
      expect(isDemoEmail('demo@reserved.test')).toBe(false);
      expect(isDemoUser({ email: '' })).toBe(false);
    } finally {
      env.demoEmail = original;
    }
  });
});

describe('Gmail validation utility', () => {
  it('accepts genuine @gmail.com addresses and preserves delivery email', () => {
    const result = parseAndValidateRegistrationEmail('  Alex.Morgan@Gmail.COM  ');
    expect(result).toEqual({
      deliveryEmail: 'alex.morgan@gmail.com',
      canonicalEmail: 'alexmorgan@gmail.com',
    });
  });

  it('canonicalizes dots and plus aliases to prevent duplicate signups', () => {
    const a = parseAndValidateRegistrationEmail('first.last+work@gmail.com');
    const b = parseAndValidateRegistrationEmail('f.i.r.s.t.l.a.s.t+personal@gmail.com');
    expect(a.canonicalEmail).toBe('firstlast@gmail.com');
    expect(b.canonicalEmail).toBe('firstlast@gmail.com');
    expect(a.deliveryEmail).toBe('first.last+work@gmail.com');
  });

  it('rejects non-Gmail domains and googlemail.com', () => {
    expect(() => parseAndValidateRegistrationEmail('user@yahoo.com')).toThrow(/gmail\.com/i);
    expect(() => parseAndValidateRegistrationEmail('user@outlook.com')).toThrow(/gmail\.com/i);
    expect(() => parseAndValidateRegistrationEmail('user@mailinator.com')).toThrow(/gmail\.com/i);
    expect(() => parseAndValidateRegistrationEmail('user@googlemail.com')).toThrow(/gmail\.com/i);
  });

  it('rejects subdomains, lookalikes, and malformed local parts', () => {
    expect(() => parseAndValidateRegistrationEmail('user@mail.gmail.com')).toThrow();
    expect(() => parseAndValidateRegistrationEmail('user@gmail.com.evil.com')).toThrow();
    expect(() => parseAndValidateRegistrationEmail('user@mygmail.com')).toThrow();
    expect(() => parseAndValidateRegistrationEmail('a@@gmail.com')).toThrow();
    expect(() => parseAndValidateRegistrationEmail('.alice@gmail.com')).toThrow();
    expect(() => parseAndValidateRegistrationEmail('alice..bob@gmail.com')).toThrow();
    expect(() => parseAndValidateRegistrationEmail('+tag@gmail.com')).toThrow();
  });

  it('canonicalizes Gmail for login while preserving non-Gmail/demo addresses', () => {
    expect(canonicalizeForLogin('  First.Last+tag@Gmail.com  ')).toBe('firstlast@gmail.com');
    expect(canonicalizeForLogin('  Demo.User@Example.Org  ')).toBe('demo.user@example.org');
  });
});

describe('OTP utility', () => {
  it('generates valid 6-digit numeric OTP strings', () => {
    for (let i = 0; i < 20; i += 1) {
      const otp = generateOtp();
      expect(otp).toMatch(/^\d{6}$/);
    }
  });

  it('verifies matching OTPs and rejects incorrect or malformed OTPs', () => {
    const original = env.otpSecret;
    env.otpSecret = 'test_only_otp_secret_value';
    try {
      const otp = generateOtp();
      const storedHash = hashOtp('alice@gmail.com', otp);
      const wrongOtp = otp === '000000' ? '111111' : '000000';

      expect(verifyOtpHash('alice@gmail.com', otp, storedHash)).toBe(true);
      expect(verifyOtpHash('alice@gmail.com', wrongOtp, storedHash)).toBe(false);
      expect(verifyOtpHash('alice@gmail.com', '12345', storedHash)).toBe(false);
      expect(verifyOtpHash('alice@gmail.com', otp, 'not-a-valid-hash')).toBe(false);
    } finally {
      env.otpSecret = original;
    }
  });

  it('binds OTP hashes to the normalized email address', () => {
    const original = env.otpSecret;
    env.otpSecret = 'test_only_otp_secret_value';
    try {
      const otp = '482913';
      const hashForAlice = hashOtp('alice@gmail.com', otp);

      expect(verifyOtpHash('ALICE@gmail.com', otp, hashForAlice)).toBe(true);
      expect(verifyOtpHash('bob@gmail.com', otp, hashForAlice)).toBe(false);
    } finally {
      env.otpSecret = original;
    }
  });

  it('fails safely when OTP_SECRET is missing', () => {
    const original = env.otpSecret;
    env.otpSecret = '';
    try {
      expect(() => hashOtp('alice@gmail.com', '123456')).toThrow(/temporarily unavailable/i);
      expect(() => verifyOtpHash('alice@gmail.com', '123456', 'a'.repeat(64))).toThrow(
        /temporarily unavailable/i
      );
    } finally {
      env.otpSecret = original;
    }
  });
});

describe('PendingVerification model & emailService', () => {
  it('defines TTL index on expiresAt and strips sensitive fields from JSON', () => {
    const indexes = PendingVerification.schema.indexes();
    const ttlIndex = indexes.find(([spec]) => spec.expiresAt === 1);
    expect(ttlIndex).toBeTruthy();
    expect(ttlIndex[1]).toMatchObject({ expireAfterSeconds: 0 });

    const doc = new PendingVerification({
      email: 'alice@gmail.com',
      deliveryEmail: 'alice@gmail.com',
      name: 'Alice',
      passwordHash: 'bcrypt-hash-placeholder',
      otpHash: 'hmac-hash-placeholder',
      expiresAt: new Date(Date.now() + 600000),
      resendAvailableAt: new Date(Date.now() + 60000),
    });
    const json = doc.toJSON();
    expect(json.passwordHash).toBeUndefined();
    expect(json.otpHash).toBeUndefined();
  });

  it('sends OTP email via mock client, escapes HTML name, and handles delivery errors', async () => {
    const sentPayloads = [];
    setEmailClient({
      emails: {
        send: async (payload) => {
          sentPayloads.push(payload);
          return { data: { id: 'mock-email-id' }, error: null };
        },
      },
    });

    try {
      const result = await sendOtpEmail({
        to: 'alice@gmail.com',
        name: '<script>alert(1)</script>',
        otp: '654321',
        expiresInMinutes: 10,
      });
      expect(result.id).toBe('mock-email-id');
      expect(sentPayloads).toHaveLength(1);
      expect(sentPayloads[0].to).toBe('alice@gmail.com');
      expect(sentPayloads[0].html).not.toContain('<script>');
      expect(sentPayloads[0].html).toContain('&lt;script&gt;');

      setEmailClient({
        emails: {
          send: async () => ({ data: null, error: { message: 'provider failure' } }),
        },
      });
      await expect(
        sendOtpEmail({ to: 'alice@gmail.com', name: 'Alice', otp: '654321', expiresInMinutes: 10 })
      ).rejects.toThrow(/unable to send verification email/i);
    } finally {
      setEmailClient(null);
    }
  });
});

describe('Currency constants & conversion utility', () => {
  it('supports INR, USD, EUR while preserving GBP legacy read metadata', () => {
    expect(SUPPORTED_CURRENCIES).toEqual(['INR', 'USD', 'EUR']);
    expect(LEGACY_CURRENCIES).toEqual(['GBP']);
    expect(isSupportedCurrency(' inr ')).toBe(true);
    expect(isSupportedCurrency('USD')).toBe(true);
    expect(isSupportedCurrency('EUR')).toBe(true);
    expect(isSupportedCurrency('GBP')).toBe(false);
    expect(isLegacyCurrency(' gbp ')).toBe(true);
    expect(isLegacyCurrency('USD')).toBe(false);
    expect(isKnownCurrency('GBP')).toBe(true);
    expect(getCurrencySymbol('INR')).toBe('₹');
    expect(getCurrencySymbol('USD')).toBe('$');
    expect(getCurrencySymbol('EUR')).toBe('€');
    expect(getCurrencySymbol('GBP')).toBe('£');
  });

  it('keeps client and backend currency constants aligned', async () => {
    const clientCurrencies = await import('../../client/src/constants/currencies.js');
    expect(clientCurrencies.SUPPORTED_CURRENCY_CODES).toEqual(SUPPORTED_CURRENCIES);
    expect(clientCurrencies.LEGACY_CURRENCIES).toEqual(LEGACY_CURRENCIES);
    expect(clientCurrencies.isLegacyCurrency('GBP')).toBe(true);
    expect(clientCurrencies.isSupportedCurrency('GBP')).toBe(false);
    expect(clientCurrencies.getCurrencySymbol('INR')).toBe(getCurrencySymbol('INR'));
  });

  it('converts accurately across INR, USD, and EUR without premature rounding', () => {
    const rates = { USD: 1, INR: 85.25, EUR: 0.92 };
    expect(convertAmount(10, 'USD', 'INR', rates)).toBeCloseTo(852.5, 8);
    expect(convertAmount(10, 'EUR', 'INR', rates)).toBeCloseTo(10 * (85.25 / 0.92), 8);
    expect(convertAmount(100, 'USD', 'EUR', rates)).toBeCloseTo(92, 8);
    expect(convertAmount(123.456, 'INR', 'INR', rates)).toBe(123.456);
  });

  it('refuses conversion when rates are missing or invalid (never invents rates)', () => {
    expect(() => convertAmount(10, 'USD', 'INR', null)).toThrow(/unavailable/i);
    expect(() => convertAmount(10, 'USD', 'INR', { USD: 1, INR: 0, EUR: 0.9 })).toThrow(/unavailable/i);
    expect(() => convertAmount(10, 'USD', 'GBP', { USD: 1, INR: 85, EUR: 0.9 })).toThrow(/only INR, USD, and EUR/i);
    expect(() => convertAmount(NaN, 'USD', 'INR', { USD: 1, INR: 85, EUR: 0.9 })).toThrow(/finite number/i);
  });
});

describe('Exchange rate provider validation & caching', () => {
  it('validates Frankfurter and Open ER-API payloads and rejects invalid base, result, numbers, and dates', () => {
    const primary = validateProviderPayload(
      { base: 'USD', date: '2026-12-26', rates: { INR: 84.5, EUR: 0.91 } },
      'frankfurter'
    );
    expect(primary.asOfDate).toBe('2026-12-26');
    expect(primary.source).toBe('frankfurter');
    expect(primary.rates).toEqual({ USD: 1, INR: 84.5, EUR: 0.91 });

    const secondary = validateProviderPayload(
      {
        result: 'success',
        base_code: 'USD',
        time_last_update_utc: 'Mon, 29 Dec 2026 00:02:31 +0000',
        rates: { INR: 84.8, EUR: 0.92 },
      },
      'open_er_api'
    );
    expect(secondary.asOfDate).toBe('2026-12-29');
    expect(secondary.source).toBe('open_er_api');

    // Wrong or missing base currency / result
    expect(() =>
      validateProviderPayload({ base: 'EUR', date: '2026-12-29', rates: { INR: 84, EUR: 1 } }, 'frankfurter')
    ).toThrow(/base currency/i);
    expect(() =>
      validateProviderPayload({ date: '2026-12-29', rates: { INR: 84, EUR: 0.9 } }, 'frankfurter')
    ).toThrow(/base currency/i);
    expect(() =>
      validateProviderPayload(
        { base_code: 'EUR', result: 'success', time_last_update_utc: 'Mon, 29 Dec 2026 00:00:00 +0000', rates: { INR: 84, EUR: 0.9 } },
        'open_er_api'
      )
    ).toThrow(/base currency/i);
    expect(() =>
      validateProviderPayload(
        { base_code: 'USD', time_last_update_utc: 'Mon, 29 Dec 2026 00:00:00 +0000', rates: { INR: 84, EUR: 0.9 } },
        'open_er_api'
      )
    ).toThrow(/unsuccessful result/i);
    expect(() =>
      validateProviderPayload({ result: 'error', base_code: 'USD', rates: { INR: 84, EUR: 0.9 } }, 'open_er_api')
    ).toThrow();

    // Non-positive, non-finite, or non-number rates (booleans, strings, null)
    expect(() =>
      validateProviderPayload({ base: 'USD', date: '2026-12-29', rates: { INR: 0, EUR: 0.9 } }, 'frankfurter')
    ).toThrow();
    expect(() =>
      validateProviderPayload({ base: 'USD', date: '2026-12-29', rates: { INR: -80, EUR: 0.9 } }, 'frankfurter')
    ).toThrow();
    expect(() =>
      validateProviderPayload({ base: 'USD', date: '2026-12-29', rates: { INR: Infinity, EUR: 0.9 } }, 'frankfurter')
    ).toThrow();
    expect(() =>
      validateProviderPayload({ base: 'USD', date: '2026-12-29', rates: { INR: true, EUR: 0.9 } }, 'frankfurter')
    ).toThrow();
    expect(() =>
      validateProviderPayload({ base: 'USD', date: '2026-12-29', rates: { INR: '84.5', EUR: 0.9 } }, 'frankfurter')
    ).toThrow();

    // Invalid or non-YYYY-MM-DD Frankfurter dates
    expect(() =>
      validateProviderPayload({ base: 'USD', date: 'not-a-date', rates: { INR: 84, EUR: 0.9 } }, 'frankfurter')
    ).toThrow();
    expect(() =>
      validateProviderPayload({ base: 'USD', date: '2026-12-29T00:00:00Z', rates: { INR: 84, EUR: 0.9 } }, 'frankfurter')
    ).toThrow();
  });

  it('falls back to secondary provider when primary fails and distinguishes asOfDate from lastCheckedAt', async () => {
    resetExchangeRateCache();
    const origFindOne = ExchangeRate.findOne;
    const origFindOneAndUpdate = ExchangeRate.findOneAndUpdate;
    ExchangeRate.findOne = () => ({ lean: async () => null });
    ExchangeRate.findOneAndUpdate = async () => null;

    const calledUrls = [];
    setFetchImpl(async (url) => {
      calledUrls.push(url);
      if (url === PRIMARY_PROVIDER_URL) {
        throw new Error('Primary timeout');
      }
      if (url === SECONDARY_PROVIDER_URL) {
        return {
          ok: true,
          json: async () => ({
            result: 'success',
            base_code: 'USD',
            time_last_update_utc: 'Fri, 26 Dec 2026 00:00:00 +0000',
            rates: { INR: 85.1, EUR: 0.93 },
          }),
        };
      }
      throw new Error('Unexpected URL');
    });

    try {
      const result = await getLatestExchangeRates({ forceRefresh: true });
      expect(calledUrls).toEqual([PRIMARY_PROVIDER_URL, SECONDARY_PROVIDER_URL]);
      expect(result.available).toBe(true);
      expect(result.isStale).toBe(false);
      expect(result.source).toBe('open_er_api');
      expect(result.asOfDate).toBe('2026-12-26');
      expect(result.lastCheckedAt).toBeTruthy();
      expect(result.pairs.usdToInr).toBeCloseTo(85.1, 6);
      expect(result.pairs.eurToInr).toBeCloseTo(85.1 / 0.93, 6);
    } finally {
      setFetchImpl(null);
      resetExchangeRateCache();
      ExchangeRate.findOne = origFindOne;
      ExchangeRate.findOneAndUpdate = origFindOneAndUpdate;
    }
  });

  it('returns cached rate as stale without updating lastCheckedAt when providers fail', async () => {
    resetExchangeRateCache();
    const oldCheckedAt = new Date('2026-12-25T10:00:00.000Z');
    const origFindOne = ExchangeRate.findOne;
    const origFindOneAndUpdate = ExchangeRate.findOneAndUpdate;
    ExchangeRate.findOne = () => ({
      lean: async () => ({
        baseCurrency: 'USD',
        rates: { USD: 1, INR: 84.2, EUR: 0.9 },
        asOfDate: '2026-12-24',
        source: 'frankfurter',
        lastCheckedAt: oldCheckedAt,
      }),
    });
    ExchangeRate.findOneAndUpdate = async () => null;

    setFetchImpl(async () => {
      throw new Error('Network outage');
    });

    try {
      const result = await getLatestExchangeRates({ forceRefresh: true });
      expect(result.available).toBe(true);
      expect(result.isStale).toBe(true);
      expect(result.status).toBe('stale');
      expect(result.asOfDate).toBe('2026-12-24');
      expect(result.lastCheckedAt).toBe(oldCheckedAt.toISOString());
    } finally {
      setFetchImpl(null);
      resetExchangeRateCache();
      ExchangeRate.findOne = origFindOne;
      ExchangeRate.findOneAndUpdate = origFindOneAndUpdate;
    }
  });

  it('returns explicit unavailable status (no fabricated values) when no cache and all providers fail', async () => {
    resetExchangeRateCache();
    const origFindOne = ExchangeRate.findOne;
    const origFindOneAndUpdate = ExchangeRate.findOneAndUpdate;
    ExchangeRate.findOne = () => ({ lean: async () => null });
    ExchangeRate.findOneAndUpdate = async () => null;
    setFetchImpl(async () => {
      throw new Error('Offline');
    });

    try {
      const result = await getLatestExchangeRates({ forceRefresh: true });
      expect(result.available).toBe(false);
      expect(result.status).toBe('unavailable');
      expect(result.rates).toBeNull();
      expect(result.pairs).toBeNull();
      expect(result.asOfDate).toBeNull();
      expect(result.lastCheckedAt).toBeNull();
    } finally {
      setFetchImpl(null);
      resetExchangeRateCache();
      ExchangeRate.findOne = origFindOne;
      ExchangeRate.findOneAndUpdate = origFindOneAndUpdate;
    }
  });

  it('deduplicates concurrent provider requests with an in-flight guard', async () => {
    resetExchangeRateCache();
    const origFindOne = ExchangeRate.findOne;
    const origFindOneAndUpdate = ExchangeRate.findOneAndUpdate;
    ExchangeRate.findOne = () => ({ lean: async () => null });
    ExchangeRate.findOneAndUpdate = async () => null;

    let fetchCount = 0;
    setFetchImpl(async () => {
      fetchCount += 1;
      await new Promise((resolve) => setTimeout(resolve, 40));
      return {
        ok: true,
        json: async () => ({ base: 'USD', date: '2026-12-29', rates: { INR: 85, EUR: 0.92 } }),
      };
    });

    try {
      const [a, b, c] = await Promise.all([
        getLatestExchangeRates(),
        getLatestExchangeRates(),
        getLatestExchangeRates(),
      ]);
      expect(fetchCount).toBe(1);
      expect(a.available).toBe(true);
      expect(b.pairs.usdToInr).toBe(85);
      expect(c.source).toBe('frankfurter');
    } finally {
      setFetchImpl(null);
      resetExchangeRateCache();
      ExchangeRate.findOne = origFindOne;
      ExchangeRate.findOneAndUpdate = origFindOneAndUpdate;
    }
  });

  it('applies in-memory failure backoff after provider failures without updating lastCheckedAt', async () => {
    expect(FAILURE_BACKOFF_MS).toBeGreaterThanOrEqual(2 * 60 * 1000);
    expect(FAILURE_BACKOFF_MS).toBeLessThanOrEqual(5 * 60 * 1000);

    resetExchangeRateCache();
    const oldCheckedAt = new Date('2026-12-25T10:00:00.000Z');
    const origFindOne = ExchangeRate.findOne;
    const origFindOneAndUpdate = ExchangeRate.findOneAndUpdate;
    ExchangeRate.findOne = () => ({
      lean: async () => ({
        baseCurrency: 'USD',
        rates: { USD: 1, INR: 84.2, EUR: 0.9 },
        asOfDate: '2026-12-24',
        source: 'frankfurter',
        lastCheckedAt: oldCheckedAt,
      }),
    });
    ExchangeRate.findOneAndUpdate = async () => null;

    let fetchCalls = 0;
    setFetchImpl(async () => {
      fetchCalls += 1;
      throw new Error('Upstream outage');
    });

    try {
      const first = await getLatestExchangeRates();
      expect(fetchCalls).toBe(2); // primary + secondary attempted once
      expect(first.available).toBe(true);
      expect(first.isStale).toBe(true);
      expect(first.status).toBe('stale');
      expect(first.lastCheckedAt).toBe(oldCheckedAt.toISOString());

      const second = await getLatestExchangeRates();
      expect(fetchCalls).toBe(2); // skipped due to failure backoff
      expect(second.isStale).toBe(true);
      expect(second.status).toBe('stale');
      expect(second.lastCheckedAt).toBe(oldCheckedAt.toISOString());
    } finally {
      setFetchImpl(null);
      resetExchangeRateCache();
      ExchangeRate.findOne = origFindOne;
      ExchangeRate.findOneAndUpdate = origFindOneAndUpdate;
    }
  });
});

describe('Date-only & timezone-safe helpers (backend & client)', () => {
  it('validates leap years, month lengths, and rejects inverted ranges', () => {
    expect(isValidDateString('2024-02-29')).toBe(true);
    expect(isValidDateString('2026-02-29')).toBe(false);
    expect(isValidDateString('2026-04-31')).toBe(false);
    expect(isValidDateString('2026-12-31')).toBe(true);
    expect(toInclusiveRangeBounds('2026-12-10', '2026-12-05')).toBeNull();

    const oneDay = toInclusiveRangeBounds('2026-12-29', '2026-12-29');
    expect(oneDay.start.toISOString()).toBe('2026-12-29T00:00:00.000Z');
    expect(oneDay.end.toISOString()).toBe('2026-12-29T23:59:59.999Z');
  });

  it('builds rolling 7-day This Week, month, year, and DST-safe calendar offsets', () => {
    const rollingWeek = buildDateRangeFromAnchor('this_week', '2026-12-29');
    expect(rollingWeek.startDate).toBe('2026-12-29');
    expect(rollingWeek.endDate).toBe('2027-01-04');

    const leapFeb = buildDateRangeFromAnchor('this_month', '2024-02-10');
    expect(leapFeb.startDate).toBe('2024-02-01');
    expect(leapFeb.endDate).toBe('2024-02-29');

    const leapWeek = buildDateRangeFromAnchor('this_week', '2024-02-27');
    expect(leapWeek.startDate).toBe('2024-02-27');
    expect(leapWeek.endDate).toBe('2024-03-04');

    const nonLeapWeek = buildDateRangeFromAnchor('this_week', '2026-02-26');
    expect(nonLeapWeek.startDate).toBe('2026-02-26');
    expect(nonLeapWeek.endDate).toBe('2026-03-04');

    const thisYear = buildDateRangeFromAnchor('this_year', '2026-06-15');
    expect(thisYear.startDate).toBe('2026-01-01');
    expect(thisYear.endDate).toBe('2026-12-31');

    // Crosses US spring-forward and fall-back DST dates cleanly
    expect(addDaysToDateString('2026-03-07', 2)).toBe('2026-03-09');
    expect(addDaysToDateString('2026-10-31', 2)).toBe('2026-11-02');
  });

  it('client format helpers use browser-local calendar dates without UTC shifts', async () => {
    const clientFormat = await import('../../client/src/utils/format.js');
    const localStartOfDay = new Date(2026, 0, 1, 0, 10, 0);
    const localEndOfDay = new Date(2026, 11, 31, 23, 50, 0);
    expect(clientFormat.getLocalDateString(localStartOfDay)).toBe('2026-01-01');
    expect(clientFormat.getLocalDateString(localEndOfDay)).toBe('2026-12-31');

    const localSample = new Date(2026, 11, 29, 0, 15, 0);
    const week = clientFormat.getDateRangeForPreset('this_week', '', '', localSample);
    expect(week).toEqual({ startDate: '2026-12-29', endDate: '2027-01-04' });

    const invalidCustom = clientFormat.getDateRangeForPreset('custom', '2026-12-10', '2026-12-01', localSample);
    expect(invalidCustom).toBeNull();

    // Date-only stays on the calendar day and timestamp formatting handles invalid input safely
    expect(clientFormat.formatDateOnly('2026-02-28')).toContain('28');
    expect(clientFormat.formatDateOnly('2026-02-29')).toBe('—');
    expect(clientFormat.formatDate('2026-04-01T00:00:00.000Z')).toBe('Apr 1, 2026');
    expect(clientFormat.formatDateTimeLocal('2026-12-29T09:30:00.000Z')).not.toBe('—');
    expect(clientFormat.formatDateTimeLocal('invalid')).toBe('—');

    // Currency formatting supports INR, USD, EUR, legacy GBP, and trims/uppercases codes
    expect(clientFormat.formatCurrency(1234.5, ' inr ')).toContain('₹');
    expect(clientFormat.formatCurrency(1234.5, 'USD')).toContain('$');
    expect(clientFormat.formatCurrency(1234.5, 'EUR')).toContain('€');
    expect(clientFormat.formatCurrency(1234.5, 'GBP')).toContain('£');
  });
});

describe('Login error classifier (recruiter-friendly UX)', () => {
  it('maps Failed to fetch / network failures to the exact waiting message', async () => {
    const {
      classifyLoginError,
      LOGIN_NETWORK_ERROR_TITLE,
      LOGIN_NETWORK_ERROR_MESSAGE,
    } = await import('../../client/src/utils/loginError.js');

    const rawFetchErr = new TypeError('Failed to fetch');
    const result = classifyLoginError(rawFetchErr);
    expect(result.kind).toBe('network');
    expect(result.title).toBe(LOGIN_NETWORK_ERROR_TITLE);
    expect(result.title).toBe('Just a moment!');
    expect(result.message).toBe(LOGIN_NETWORK_ERROR_MESSAGE);
    expect(result.message).toBe(
      "We're getting things ready. Please wait a few seconds and try signing in again."
    );
    expect(result.message).not.toMatch(/failed to fetch/i);
    expect(result.showRetry).toBe(true);
  });

  it('preserves invalid credentials message and handles 5xx separately', async () => {
    const { classifyLoginError, LOGIN_SERVER_ERROR_MESSAGE } = await import(
      '../../client/src/utils/loginError.js'
    );

    const authErr = Object.assign(new Error('Invalid email or password.'), { status: 401 });
    const authResult = classifyLoginError(authErr);
    expect(authResult.kind).toBe('auth');
    expect(authResult.message).toBe('Invalid email or password.');
    expect(authResult.showRetry).toBe(false);

    const serverErr = Object.assign(new Error('Internal stack trace leak'), { status: 500 });
    const serverResult = classifyLoginError(serverErr);
    expect(serverResult.kind).toBe('server');
    expect(serverResult.message).toBe(LOGIN_SERVER_ERROR_MESSAGE);
    expect(serverResult.message).not.toMatch(/stack trace/i);
    expect(serverResult.showRetry).toBe(true);
  });

  it('does not misclassify validation, rate limit, OTP, or ambiguous 5xx errors as network failures', async () => {
    const {
      classifyLoginError,
      LOGIN_NETWORK_ERROR_TITLE,
      LOGIN_SERVER_ERROR_MESSAGE,
    } = await import('../../client/src/utils/loginError.js');

    const validationErr = Object.assign(new Error('Please provide a valid email address'), { status: 400 });
    expect(classifyLoginError(validationErr).kind).toBe('validation');

    const otpErr = Object.assign(new Error('Invalid verification code. 4 attempts remaining.'), { status: 400 });
    const otpResult = classifyLoginError(otpErr);
    expect(otpResult.kind).toBe('validation');
    expect(otpResult.title).not.toBe(LOGIN_NETWORK_ERROR_TITLE);

    const rateLimitErr = Object.assign(new Error('Too many login attempts.'), { status: 429 });
    expect(classifyLoginError(rateLimitErr).kind).toBe('rate_limit');

    // Even if an HTTP error message mentions network failure, status >= 400 must not map to 'network'.
    const misleading400 = Object.assign(new Error('Network request failed upstream'), { status: 400 });
    expect(classifyLoginError(misleading400).kind).toBe('validation');

    for (const status of [500, 502, 503, 504]) {
      const proxyLikeErr = Object.assign(new Error(`Request failed with status ${status}`), {
        status,
        hasJsonBody: false,
      });
      const res = classifyLoginError(proxyLikeErr);
      expect(res.kind).toBe('server');
      expect(res.message).toBe(LOGIN_SERVER_ERROR_MESSAGE);
      expect(res.title).not.toBe(LOGIN_NETWORK_ERROR_TITLE);
    }

    const apiNetworkErr = Object.assign(
      new Error('Unable to reach the server right now.'),
      { status: 0, isNetworkError: true }
    );
    const networkRes = classifyLoginError(apiNetworkErr);
    expect(networkRes.kind).toBe('network');
    expect(networkRes.title).toBe(LOGIN_NETWORK_ERROR_TITLE);
    expect(networkRes.showRetry).toBe(true);
  });
});

describe('Stage F2 currency conversion engine (shared frontend & backend helpers)', () => {
  const sampleRates = {
    available: true,
    isStale: false,
    rates: { USD: 1, INR: 85, EUR: 0.9 },
    asOfDate: '2026-12-26',
  };

  it('converts across INR, USD, and EUR with full precision and handles same-currency offline', async () => {
    const conv = await import('../../client/src/utils/currencyConversion.js');

    // Same-currency works even without exchange rates
    expect(conv.convertMoney(123.456, 'INR', 'INR', null)).toEqual({
      value: 123.456,
      status: 'same_currency',
      usedStaleRates: false,
    });

    // Cross-currency math preserves full precision
    const usdToInr = conv.convertMoney(10, 'USD', 'INR', sampleRates);
    expect(usdToInr.status).toBe('converted');
    expect(usdToInr.value).toBeCloseTo(850, 10);

    const eurToInr = conv.convertMoney(9, 'EUR', 'INR', sampleRates);
    expect(eurToInr.value).toBeCloseTo(9 * (85 / 0.9), 10);

    const inrToEur = conv.convertMoney(850, 'INR', 'EUR', sampleRates);
    expect(inrToEur.value).toBeCloseTo(9, 10);

    // Stale rate propagation
    const staleRes = conv.convertMoney(10, 'USD', 'INR', { ...sampleRates, isStale: true });
    expect(staleRes.status).toBe('converted_stale');
    expect(staleRes.usedStaleRates).toBe(true);

    // Missing, null, legacy GBP, and unavailable rates never fabricate values
    expect(conv.convertMoney(100, null, 'USD', sampleRates).value).toBeNull();
    expect(conv.convertMoney(100, 'GBP', 'USD', sampleRates).status).toBe('unsupported_currency');
    expect(conv.convertMoney(100, 'USD', 'GBP', sampleRates).status).toBe('unsupported_display');
    expect(conv.convertMoney(100, 'EUR', 'USD', { available: false, rates: null }).status).toBe('unavailable');
  });

  it('computes mixed-currency dashboard totals, savingsRate, category shares, and budget alerts accurately', async () => {
    const conv = await import('../../client/src/utils/currencyConversion.js');

    const rawDashboard = {
      totalsByCurrency: [
        { type: 'income', currency: 'USD', total: 1000, count: 1 },
        { type: 'expense', currency: 'INR', total: 8500, count: 1 }, // $100
        { type: 'expense', currency: 'EUR', total: 180, count: 1 },  // $200
        { type: 'expense', currency: null, total: 99999, count: 1 }, // excluded legacy
      ],
      categoryByCurrency: [
        { category: 'Food', currency: 'INR', amount: 8500, count: 1 },  // $100
        { category: 'Travel', currency: 'EUR', amount: 180, count: 1 }, // $200
        { category: 'Other', currency: null, amount: 99999, count: 1 }, // excluded legacy
      ],
      trendMonths: [{ key: '2026-04', label: 'Apr 26' }],
      trendByCurrency: [
        { month: '2026-04', type: 'income', currency: 'USD', total: 1000, count: 1 },
        { month: '2026-04', type: 'expense', currency: 'INR', total: 8500, count: 1 },
      ],
      budgetsRaw: [
        { _id: 'b1', category: 'Food', limitAmount: 120, currency: 'USD' },   // 100/120 = 83.3% warning
        { _id: 'b2', category: 'Travel', limitAmount: 180, currency: 'USD' }, // 200/180 = 111.1% exceeded
        { _id: 'b3', category: 'Other', limitAmount: 50, currency: null },    // legacy budget
      ],
    };

    const usdView = conv.computeDashboardViewModel(rawDashboard, 'USD', sampleRates);
    expect(usdView.summary.totalIncome).toBeCloseTo(1000, 8);
    expect(usdView.summary.totalExpenses).toBeCloseTo(300, 8);
    expect(usdView.summary.netSavings).toBeCloseTo(700, 8);
    expect(usdView.summary.savingsRate).toBe(70);
    expect(usdView.legacySummary.transactionCount).toBe(1);
    expect(usdView.legacySummary.budgetCount).toBe(1);
    expect(usdView.categoryBreakdown.map((c) => [c.category, c.share])).toEqual([
      ['Travel', 66.7],
      ['Food', 33.3],
    ]);
    expect(usdView.budgetAlerts.map((a) => [a.category, a.status, a.percentage])).toEqual([
      ['Travel', 'exceeded', 111.1],
      ['Food', 'warning', 83.3],
    ]);

    // Switching immediately to INR recalculates using exact ratio
    const inrView = conv.computeDashboardViewModel(rawDashboard, 'INR', sampleRates);
    expect(inrView.summary.totalIncome).toBeCloseTo(85000, 8);
    expect(inrView.summary.totalExpenses).toBeCloseTo(25500, 8);
    expect(inrView.summary.savingsRate).toBe(70);

    // Unavailable rates never mix currencies
    const offlineView = conv.computeDashboardViewModel(rawDashboard, 'USD', {
      available: false,
      rates: null,
    });
    expect(offlineView.summary.conversionUnavailable).toBe(true);
    expect(offlineView.summary.totalExpenses).toBeNull();
    expect(offlineView.categoryUnavailable).toBe(true);
  });

  it('computes budget view model thresholds and handles legacy/unavailable states safely', async () => {
    const conv = await import('../../client/src/utils/currencyConversion.js');

    const budgetsData = {
      items: [
        {
          _id: 'b1',
          category: 'Food',
          limitAmount: 100,
          currency: 'USD',
          spentByCurrency: [
            { currency: 'INR', amount: 8500, count: 1 }, // $100 -> 100% exceeded
            { currency: null, amount: 500, count: 1 },
          ],
        },
        {
          _id: 'b2',
          category: 'Housing',
          limitAmount: 1000,
          currency: null,
          spentByCurrency: [],
        },
      ],
    };

    const view = conv.computeBudgetsViewModel(budgetsData, 'EUR', sampleRates);
    expect(view.items[0].status).toBe('exceeded');
    expect(view.items[0].percentage).toBe(100);
    expect(view.items[0].limitAmount).toBeCloseTo(90, 8);
    expect(view.items[0].spent).toBeCloseTo(90, 8);
    expect(view.items[0].legacyExpenseCount).toBe(1);
    expect(view.items[1].conversionStatus).toBe('legacy_budget');
    expect(view.excludedLegacyBudgetCount).toBe(1);

    const offline = conv.computeBudgetsViewModel(budgetsData, 'USD', { available: false, rates: null });
    expect(offline.items[0].conversionStatus).toBe('unavailable');
    expect(offline.conversionUnavailable).toBe(true);
  });

  it('backend currencyMath helpers match frontend conversion policy and client format avoids fabricating symbol for null', async () => {
    const clientFormat = await import('../../client/src/utils/format.js');
    expect(clientFormat.formatCurrency(1234.5, null)).toBe('1,234.50');
    expect(clientFormat.formatRawAmount(1234.5)).toBe('1,234.50');
    expect(clientFormat.formatCompactCurrency(12000, 'USD')).toContain('$');

    const serialized = serializeWithCurrency({ amount: 50 });
    expect(serialized.currency).toBeNull();

    const sum = sumBucketsToTarget(
      [
        { currency: 'USD', amount: 100, count: 1 },
        { currency: 'EUR', amount: 90, count: 1 },
        { currency: null, amount: 500, count: 1 },
      ],
      'INR',
      sampleRates
    );
    expect(sum.total).toBeCloseTo(17000, 8);
    expect(sum.excludedLegacyCount).toBe(1);

    expect(convertSingleValue(100, null, 'USD', sampleRates)).toEqual({
      value: null,
      status: 'legacy_unspecified',
    });
  });
});

describe('Stage F3 flexible budget duration & calendar math', () => {
  it('exposes exactly the 7 approved duration types and excludes 11_days', async () => {
    const clientFormat = await import('../../client/src/utils/format.js');
    expect(BUDGET_DURATION_TYPES).toEqual([
      '1_day',
      '1_week',
      '10_days',
      '1_month',
      '2_months',
      '1_year',
      'custom',
    ]);
    expect(BUDGET_DURATION_TYPES).not.toContain('11_days');
    expect(clientFormat.BUDGET_DURATION_OPTIONS.map((o) => o.value)).toEqual(BUDGET_DURATION_TYPES);
    expect(computeBudgetEndDate('2026-12-01', '11_days')).toBeNull();
    expect(clientFormat.computeBudgetEndDate('2026-12-01', '11_days')).toBe('');
  });

  it('computes inclusive end dates with month-end clamping and leap year handling', async () => {
    const clientFormat = await import('../../client/src/utils/format.js');

    expect(computeBudgetEndDate('2026-12-10', '1_day')).toBe('2026-12-10');
    expect(getInclusiveDayCount('2026-12-10', '2026-12-10')).toBe(1);

    expect(computeBudgetEndDate('2026-12-10', '1_week')).toBe('2026-12-16');
    expect(getInclusiveDayCount('2026-12-10', '2026-12-16')).toBe(7);

    expect(computeBudgetEndDate('2026-12-10', '10_days')).toBe('2026-12-19');
    expect(getInclusiveDayCount('2026-12-10', '2026-12-19')).toBe(10);

    // Calendar month starting on the 1st matches full calendar month
    expect(computeBudgetEndDate('2026-12-01', '1_month')).toBe('2026-12-31');
    expect(computeBudgetEndDate('2024-02-01', '1_month')).toBe('2024-02-29'); // leap year
    expect(computeBudgetEndDate('2026-02-01', '1_month')).toBe('2026-02-28');

    // Month-end clamping (Jan 31 -> clamped Feb 28/29 -> inclusive end minus 1 day)
    expect(addMonthsClamped('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonthsClamped('2024-01-31', 1)).toBe('2024-02-29');
    expect(computeBudgetEndDate('2026-01-31', '1_month')).toBe('2026-02-27');
    expect(computeBudgetEndDate('2024-01-31', '1_month')).toBe('2024-02-28');

    // 2 months and 1 year with clamping
    expect(computeBudgetEndDate('2026-01-01', '2_months')).toBe('2026-02-28');
    expect(computeBudgetEndDate('2026-12-31', '2_months')).toBe('2027-02-27');
    expect(computeBudgetEndDate('2026-01-01', '1_year')).toBe('2026-12-31');
    expect(computeBudgetEndDate('2024-02-29', '1_year')).toBe('2025-02-27');

    // Custom date range validation
    expect(computeBudgetEndDate('2026-12-10', 'custom', '2026-12-25')).toBe('2026-12-25');
    expect(computeBudgetEndDate('2026-12-10', 'custom', '2026-12-09')).toBeNull();
    expect(computeBudgetEndDate('2026-02-29', '1_day')).toBeNull();

    // Frontend helper parity
    expect(clientFormat.computeBudgetEndDate('2026-12-10', '10_days')).toBe('2026-12-19');
    expect(clientFormat.computeBudgetEndDate('2026-01-31', '1_month')).toBe('2026-02-27');
    expect(clientFormat.computeBudgetEndDate('2024-02-29', '1_year')).toBe('2025-02-27');
  });

  it('resolves legacy monthly budgets in memory and checks range overlaps accurately', () => {
    const legacy = resolveBudgetPeriod({ month: '2026-12' });
    expect(legacy).toEqual({
      startDate: '2026-12-01',
      endDate: '2026-12-31',
      durationType: '1_month',
      durationDays: 31,
      isLegacyMonthly: true,
    });

    const flexible = resolveBudgetPeriod({
      startDate: '2026-12-25',
      endDate: '2027-01-03',
      durationType: '10_days',
    });
    expect(flexible).toEqual({
      startDate: '2026-12-25',
      endDate: '2027-01-03',
      durationType: '10_days',
      durationDays: 10,
      isLegacyMonthly: false,
    });

    const decBounds = getMonthStringBounds('2026-12');
    expect(doDateRangesOverlap('2026-12-25', '2027-01-03', decBounds.startDate, decBounds.endDate)).toBe(true);
    expect(doDateRangesOverlap('2027-01-01', '2027-01-10', decBounds.startDate, decBounds.endDate)).toBe(false);
    expect(doDateRangesOverlap('2026-11-20', '2026-12-01', decBounds.startDate, decBounds.endDate)).toBe(true);
  });

  it('dashboard view model uses per-budget spentByCurrency for full-window alerts', async () => {
    const conv = await import('../../client/src/utils/currencyConversion.js');
    const fxRates = {
      available: true,
      isStale: false,
      rates: { USD: 1, INR: 85, EUR: 0.9 },
      asOfDate: '2026-12-26',
    };
    const view = conv.computeDashboardViewModel(
      {
        totalsByCurrency: [{ type: 'expense', currency: 'USD', total: 50, count: 1 }],
        categoryByCurrency: [{ category: 'Food', currency: 'USD', amount: 50, count: 1 }],
        trendMonths: [],
        trendByCurrency: [],
        budgetsRaw: [
          {
            _id: 'cross-month-1',
            category: 'Food',
            limitAmount: 100,
            currency: 'USD',
            startDate: '2026-12-25',
            endDate: '2027-01-03',
            durationType: '10_days',
            isLegacyMonthly: false,
            spentByCurrency: [{ currency: 'USD', amount: 90, count: 2 }], // includes Jan spend -> 90% warning
          },
        ],
      },
      'USD',
      fxRates
    );

    expect(view.budgetAlerts).toHaveLength(1);
    expect(view.budgetAlerts[0].percentage).toBe(90);
    expect(view.budgetAlerts[0].status).toBe('warning');
  });
});

describe('Login timeout & wake-up error handling (Stage F7/F8)', () => {
  it('classifies timeout errors distinctly from invalid credentials and network errors', async () => {
    const { classifyLoginError } = await import('../../client/src/utils/loginError.js');
    const timeoutErr = Object.assign(new Error('Timed out'), {
      status: 0,
      isNetworkError: true,
      isTimeoutError: true,
    });
    const res = classifyLoginError(timeoutErr);
    expect(res.kind).toBe('timeout');
    expect(res.showRetry).toBe(true);
    expect(res.title).toMatch(/timed out/i);
  });
});
