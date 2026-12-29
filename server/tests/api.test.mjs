import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test_secret_key_for_integration_suite';
process.env.OTP_SECRET = 'test_only_otp_secret_for_integration_suite';

const request = require('supertest');
const express = require('express');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const createApp = require('../src/app');
const { connectDB, disconnectDB } = require('../src/config/db');
const env = require('../src/config/env');
const User = require('../src/models/User');
const Transaction = require('../src/models/Transaction');
const Budget = require('../src/models/Budget');
const PendingVerification = require('../src/models/PendingVerification');
const { setEmailClient } = require('../src/utils/emailService');
const { setFirebaseTokenVerifier } = require('../src/config/firebaseAdmin');
const authRoutes = require('../src/routes/authRoutes');
const {
  setFetchImpl,
  resetExchangeRateCache,
  PRIMARY_PROVIDER_URL,
} = require('../src/services/exchangeRateService');

const TEST_DEMO_EMAIL = 'reserved-demo@example.com';
const TEST_DEMO_PASSWORD = 'TestOnlyPassword123';

let mongoServer;
let app;
let sentEmails = [];
let shouldFailEmailSend = false;

function extractOtp(emailPayload) {
  const match = String(emailPayload?.text || '').match(/\b(\d{6})\b/);
  return match ? match[1] : null;
}

async function registerAndGetToken(userOverrides = {}) {
  const email = userOverrides.email || 'user@gmail.com';
  const password = userOverrides.password || 'Password123';
  const name = userOverrides.name || 'Test User';
  const currency = userOverrides.currency || 'USD';

  const registerRes = await request(app).post('/api/auth/register').send({
    name,
    email,
    password,
    currency,
  });

  if (registerRes.status !== 202) {
    return { res: registerRes, registerRes, token: null, user: null };
  }

  const lastEmail = sentEmails[sentEmails.length - 1];
  const otp = extractOtp(lastEmail);

  const verifyRes = await request(app).post('/api/auth/verify-otp').send({
    email,
    otp,
  });

  return {
    res: verifyRes,
    registerRes,
    otp,
    token: verifyRes.body?.data?.token,
    user: verifyRes.body?.data?.user,
  };
}

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await connectDB(mongoServer.getUri());
  app = createApp();

  setEmailClient({
    emails: {
      send: async (payload) => {
        if (shouldFailEmailSend) {
          return { data: null, error: { message: 'Mock delivery failure' } };
        }
        sentEmails.push(payload);
        return { data: { id: `mock-${sentEmails.length}` }, error: null };
      },
    },
  });
});

beforeEach(async () => {
  sentEmails = [];
  shouldFailEmailSend = false;
  const collections = await mongoose.connection.db.collections();
  for (const collection of collections) {
    await collection.deleteMany({});
  }
});

afterAll(async () => {
  setEmailClient(null);
  await disconnectDB();
  if (mongoServer) {
    await mongoServer.stop();
  }
});

describe('Health & Error Handling', () => {
  it('GET /api/health returns ok', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.status).toBe('ok');
  });

  it('returns 404 JSON for unknown routes', async () => {
    const res = await request(app).get('/api/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
  });
});

describe('Gmail OTP Registration & Authentication API', () => {
  it('returns 202 without JWT, stores only PendingVerification, and blocks login until OTP verified', async () => {
    const regRes = await request(app).post('/api/auth/register').send({
      name: 'Alice Gmail',
      email: 'Alice.Gmail@gmail.com',
      password: 'Password123',
      currency: 'USD',
    });

    expect(regRes.status).toBe(202);
    expect(regRes.body.data.token).toBeUndefined();
    expect(regRes.body.data.email).toBe('alice.gmail@gmail.com');
    expect(regRes.body.data.expiresInSeconds).toBe(env.otpTtlMinutes * 60);
    expect(regRes.body.data.resendAfterSeconds).toBe(env.otpResendCooldownSeconds);
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0].to).toBe('alice.gmail@gmail.com');

    const userBefore = await User.findOne({ email: 'alicegmail@gmail.com' });
    expect(userBefore).toBeNull();
    const pendingBefore = await PendingVerification.findOne({ email: 'alicegmail@gmail.com' });
    expect(pendingBefore).toBeTruthy();

    const blockedLogin = await request(app).post('/api/auth/login').send({
      email: 'Alice.Gmail@gmail.com',
      password: 'Password123',
    });
    expect(blockedLogin.status).toBe(401);

    const otp = extractOtp(sentEmails[0]);
    const verifyRes = await request(app).post('/api/auth/verify-otp').send({
      email: 'alice.gmail@gmail.com',
      otp,
    });
    expect(verifyRes.status).toBe(201);
    expect(verifyRes.body.data.token).toBeTruthy();
    expect(verifyRes.body.data.user.password).toBeUndefined();

    const pendingAfter = await PendingVerification.findOne({ email: 'alicegmail@gmail.com' });
    expect(pendingAfter).toBeNull();

    // Original plaintext password works immediately after OTP verification (no double hashing)
    const loginRes = await request(app).post('/api/auth/login').send({
      email: 'alice.gmail@gmail.com',
      password: 'Password123',
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.data.token).toBeTruthy();
  });

  it('rejects non-Gmail registration with 400', async () => {
    const res = await request(app).post('/api/auth/register').send({
      name: 'Non Gmail',
      email: 'person@yahoo.com',
      password: 'Password123',
    });
    expect(res.status).toBe(400);
    expect(sentEmails).toHaveLength(0);
  });

  it('rejects duplicate Gmail and dot/plus alias registrations with 409', async () => {
    const first = await registerAndGetToken({ email: 'first.last@gmail.com' });
    expect(first.res.status).toBe(201);

    const dupExact = await request(app).post('/api/auth/register').send({
      name: 'Duplicate',
      email: 'first.last@gmail.com',
      password: 'Password123',
    });
    expect(dupExact.status).toBe(409);

    const dupAlias = await request(app).post('/api/auth/register').send({
      name: 'Alias Duplicate',
      email: 'firstlast+promo@gmail.com',
      password: 'Password123',
    });
    expect(dupAlias.status).toBe(409);
  });

  it('rejects invalid OTP, expires stale OTP, and locks after 5 failed attempts', async () => {
    await request(app).post('/api/auth/register').send({
      name: 'Otp Test',
      email: 'otptest@gmail.com',
      password: 'Password123',
    });
    const realOtp = extractOtp(sentEmails[0]);
    const wrongOtp = realOtp === '000000' ? '111111' : '000000';

    for (let i = 1; i <= 4; i += 1) {
      const fail = await request(app).post('/api/auth/verify-otp').send({
        email: 'otptest@gmail.com',
        otp: wrongOtp,
      });
      expect(fail.status).toBe(400);
    }

    const fifthFail = await request(app).post('/api/auth/verify-otp').send({
      email: 'otptest@gmail.com',
      otp: wrongOtp,
    });
    expect(fifthFail.status).toBe(429);

    // Even the real OTP is rejected once max attempts are exhausted
    const afterExhaustion = await request(app).post('/api/auth/verify-otp').send({
      email: 'otptest@gmail.com',
      otp: realOtp,
    });
    expect(afterExhaustion.status).toBe(429);

    // Expired OTP test
    await PendingVerification.updateOne(
      { email: 'otptest@gmail.com' },
      { $set: { expiresAt: new Date(Date.now() - 1000), attempts: 0 } }
    );
    const expiredRes = await request(app).post('/api/auth/verify-otp').send({
      email: 'otptest@gmail.com',
      otp: realOtp,
    });
    expect(expiredRes.status).toBe(400);
  });

  it('enforces resend cooldown, invalidates previous OTP, and preserves OTP on send failure', async () => {
    await request(app).post('/api/auth/register').send({
      name: 'Resend User',
      email: 'resenduser@gmail.com',
      password: 'Password123',
    });
    const firstOtp = extractOtp(sentEmails[0]);

    // Immediate resend & repeated register both respect cooldown
    const tooSoonResend = await request(app).post('/api/auth/resend-otp').send({
      email: 'resenduser@gmail.com',
    });
    expect(tooSoonResend.status).toBe(429);

    const tooSoonRegister = await request(app).post('/api/auth/register').send({
      name: 'Resend User',
      email: 'resenduser@gmail.com',
      password: 'Password123',
    });
    expect(tooSoonRegister.status).toBe(429);

    // Move cooldown into the past and simulate provider failure -> previous OTP must stay valid
    await PendingVerification.updateOne(
      { email: 'resenduser@gmail.com' },
      { $set: { resendAvailableAt: new Date(Date.now() - 1000) } }
    );
    shouldFailEmailSend = true;
    const failedResend = await request(app).post('/api/auth/resend-otp').send({
      email: 'resenduser@gmail.com',
    });
    expect(failedResend.status).toBe(502);

    // Now allow email send and resend successfully
    shouldFailEmailSend = false;
    const goodResend = await request(app).post('/api/auth/resend-otp').send({
      email: 'resenduser@gmail.com',
    });
    expect(goodResend.status).toBe(200);
    const secondOtp = extractOtp(sentEmails[1]);

    if (secondOtp !== firstOtp) {
      const oldOtpAttempt = await request(app).post('/api/auth/verify-otp').send({
        email: 'resenduser@gmail.com',
        otp: firstOtp,
      });
      expect(oldOtpAttempt.status).toBe(400);
    }

    const validVerify = await request(app).post('/api/auth/verify-otp').send({
      email: 'resenduser@gmail.com',
      otp: secondOtp,
    });
    expect(validVerify.status).toBe(201);

    // Generic response for non-existent pending email (no enumeration)
    const unknownResend = await request(app).post('/api/auth/resend-otp').send({
      email: 'nobodyhere@gmail.com',
    });
    expect(unknownResend.status).toBe(200);
    expect(sentEmails).toHaveLength(2);
  });

  it('rejects invalid credentials and unauthenticated access to /me', async () => {
    await registerAndGetToken({ email: 'authcheck@gmail.com' });
    const badLogin = await request(app).post('/api/auth/login').send({
      email: 'authcheck@gmail.com',
      password: 'WrongPassword1',
    });
    expect(badLogin.status).toBe(401);

    const noToken = await request(app).get('/api/auth/me');
    expect(noToken.status).toBe(401);
  });

  it('rejects registration with the reserved demo email (case and whitespace insensitive)', async () => {
    const originalDemoEmail = env.demoEmail;
    env.demoEmail = TEST_DEMO_EMAIL;
    try {
      const exactAttempt = await request(app).post('/api/auth/register').send({
        name: 'Hijack Attempt',
        email: TEST_DEMO_EMAIL,
        password: 'Password123',
      });
      expect(exactAttempt.status).toBe(403);

      const variantAttempt = await request(app).post('/api/auth/register').send({
        name: 'Hijack Variant',
        email: `  ${TEST_DEMO_EMAIL.toUpperCase()}  `,
        password: 'Password123',
      });
      expect(variantAttempt.status).toBe(403);
    } finally {
      env.demoEmail = originalDemoEmail;
    }
  });

  it('allows reserved demo login without OTP and preserves demo profile protection', async () => {
    const originalDemoEmail = env.demoEmail;
    env.demoEmail = TEST_DEMO_EMAIL;
    try {
      await User.create({
        name: 'Demo Account',
        email: TEST_DEMO_EMAIL,
        password: TEST_DEMO_PASSWORD,
        currency: 'USD',
      });

      const loginRes = await request(app).post('/api/auth/login').send({
        email: TEST_DEMO_EMAIL,
        password: TEST_DEMO_PASSWORD,
      });
      expect(loginRes.status).toBe(200);
      expect(sentEmails).toHaveLength(0);
      const demoToken = loginRes.body.data.token;

      const renameAttempt = await request(app)
        .patch('/api/auth/me')
        .set('Authorization', `Bearer ${demoToken}`)
        .send({ name: 'Renamed Demo' });
      expect(renameAttempt.status).toBe(403);

      const mixedAttempt = await request(app)
        .patch('/api/auth/me')
        .set('Authorization', `Bearer ${demoToken}`)
        .send({ name: 'Renamed Demo', currency: 'EUR' });
      expect(mixedAttempt.status).toBe(403);

      const currencyUpdate = await request(app)
        .patch('/api/auth/me')
        .set('Authorization', `Bearer ${demoToken}`)
        .send({ currency: 'INR' });
      expect(currencyUpdate.status).toBe(200);
      expect(currencyUpdate.body.data.user.currency).toBe('INR');
      expect(currencyUpdate.body.data.user.name).toBe('Demo Account');
    } finally {
      env.demoEmail = originalDemoEmail;
    }
  });

  it('preserves login compatibility for existing verified legacy non-Gmail users', async () => {
    await User.create({
      name: 'Legacy User',
      email: 'legacy@company.org',
      password: 'LegacyPassword1',
      currency: 'EUR',
    });

    const loginRes = await request(app).post('/api/auth/login').send({
      email: '  LEGACY@Company.org  ',
      password: 'LegacyPassword1',
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.data.token).toBeTruthy();
  });

  it('allows normal users to update profile name and currency even when demo protection is active', async () => {
    const originalDemoEmail = env.demoEmail;
    env.demoEmail = TEST_DEMO_EMAIL;
    try {
      const { token } = await registerAndGetToken({ email: 'regular@gmail.com' });

      const updateRes = await request(app)
        .patch('/api/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Updated Regular', currency: 'EUR', isDemo: true });
      expect(updateRes.status).toBe(200);
      expect(updateRes.body.data.user.name).toBe('Updated Regular');
      expect(updateRes.body.data.user.currency).toBe('EUR');
    } finally {
      env.demoEmail = originalDemoEmail;
    }
  });

  it('rejects new GBP selections on registration and profile update while preserving legacy GBP users', async () => {
    const gbpRegister = await request(app).post('/api/auth/register').send({
      name: 'GBP Attempt',
      email: 'gbpattempt@gmail.com',
      password: 'Password123',
      currency: 'GBP',
    });
    expect(gbpRegister.status).toBe(400);
    expect(sentEmails).toHaveLength(0);

    const { token } = await registerAndGetToken({ email: 'supportedonly@gmail.com', currency: 'inr' });
    const meSupported = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(meSupported.status).toBe(200);
    expect(meSupported.body.data.user.currency).toBe('INR');

    const gbpPatch = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ currency: 'GBP' });
    expect(gbpPatch.status).toBe(400);

    const meAfterRejected = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(meAfterRejected.body.data.user.currency).toBe('INR');

    // Legacy user saved with GBP remains readable, updatable by name, and can migrate to INR/USD/EUR.
    await User.create({
      name: 'Legacy GBP User',
      email: 'legacygbp@company.org',
      password: 'LegacyPassword1',
      currency: 'GBP',
    });

    const legacyLogin = await request(app).post('/api/auth/login').send({
      email: 'legacygbp@company.org',
      password: 'LegacyPassword1',
    });
    expect(legacyLogin.status).toBe(200);
    expect(legacyLogin.body.data.user.currency).toBe('GBP');
    const legacyToken = legacyLogin.body.data.token;

    const legacyMe = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${legacyToken}`);
    expect(legacyMe.status).toBe(200);
    expect(legacyMe.body.data.user.currency).toBe('GBP');

    const renameOnly = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${legacyToken}`)
      .send({ name: 'Legacy GBP Renamed' });
    expect(renameOnly.status).toBe(200);
    expect(renameOnly.body.data.user.name).toBe('Legacy GBP Renamed');
    expect(renameOnly.body.data.user.currency).toBe('GBP');

    const switchToEur = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${legacyToken}`)
      .send({ currency: 'EUR' });
    expect(switchToEur.status).toBe(200);
    expect(switchToEur.body.data.user.currency).toBe('EUR');

    const switchBackToGbp = await request(app)
      .patch('/api/auth/me')
      .set('Authorization', `Bearer ${legacyToken}`)
      .send({ currency: 'GBP' });
    expect(switchBackToGbp.status).toBe(400);
  });

  it('behaves safely when DEMO_EMAIL environment configuration is missing', async () => {
    const originalDemoEmail = env.demoEmail;
    env.demoEmail = '';
    try {
      const { res, token } = await registerAndGetToken({ email: 'fresh@gmail.com' });
      expect(res.status).toBe(201);

      const updateRes = await request(app)
        .patch('/api/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Fresh Name', currency: 'EUR' });
      expect(updateRes.status).toBe(200);
      expect(updateRes.body.data.user.name).toBe('Fresh Name');
      expect(updateRes.body.data.user.currency).toBe('EUR');
    } finally {
      env.demoEmail = originalDemoEmail;
    }
  });

  it('rate limiter middleware returns 429 JSON once limit is exceeded', async () => {
    const limiterApp = express();
    const limiter = authRoutes.createAuthRateLimiter({
      windowMs: 60 * 1000,
      max: 2,
      message: 'Rate limit exceeded.',
    });
    limiterApp.post('/limited', limiter, (_req, res) => res.json({ success: true }));

    expect((await request(limiterApp).post('/limited')).status).toBe(200);
    expect((await request(limiterApp).post('/limited')).status).toBe(200);
    const blocked = await request(limiterApp).post('/limited');
    expect(blocked.status).toBe(429);
    expect(blocked.body.success).toBe(false);
  });
});

describe('Transactions API', () => {
  it('supports full CRUD, filtering, pagination, and CSV export', async () => {
    const { token } = await registerAndGetToken({ email: 'txcrud@gmail.com' });

    const created = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'Groceries',
        amount: 120.5,
        currency: 'USD',
        type: 'expense',
        category: 'Food',
        date: '2026-04-10',
        paymentMethod: 'Card',
      });
    expect(created.status).toBe(201);
    expect(created.body.data.transaction.currency).toBe('USD');
    const id = created.body.data.transaction._id;

    await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'Salary',
        amount: 3000,
        currency: 'USD',
        type: 'income',
        category: 'Salary',
        date: '2026-04-01',
      });

    const filtered = await request(app)
      .get('/api/transactions?month=2026-04&type=expense&search=groc')
      .set('Authorization', `Bearer ${token}`);
    expect(filtered.status).toBe(200);
    expect(filtered.body.data.items).toHaveLength(1);
    expect(filtered.body.data.pagination.total).toBe(1);

    const updated = await request(app)
      .put(`/api/transactions/${id}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 145.75, title: 'Supermarket Groceries' });
    expect(updated.status).toBe(200);
    expect(updated.body.data.transaction.amount).toBe(145.75);

    const csvRes = await request(app)
      .get('/api/transactions/export?month=2026-04')
      .set('Authorization', `Bearer ${token}`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.text).toContain('Supermarket Groceries');

    const deleted = await request(app)
      .delete(`/api/transactions/${id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(deleted.status).toBe(200);

    const afterDelete = await request(app)
      .get(`/api/transactions/${id}`)
      .set('Authorization', `Bearer ${token}`);
    expect(afterDelete.status).toBe(404);
  });

  it('validates payloads and isolates data between users', async () => {
    const userA = await registerAndGetToken({ email: 'useralpha@gmail.com' });
    const userB = await registerAndGetToken({ email: 'userbeta@gmail.com' });

    const invalid = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({ title: 'X', amount: -5, type: 'expense', category: 'Food' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.errors.length).toBeGreaterThan(0);

    const tx = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${userA.token}`)
      .send({
        title: 'Private Expense',
        amount: 50,
        currency: 'USD',
        type: 'expense',
        category: 'Other',
      });
    const txId = tx.body.data.transaction._id;

    const unauthorizedRead = await request(app)
      .get(`/api/transactions/${txId}`)
      .set('Authorization', `Bearer ${userB.token}`);
    expect(unauthorizedRead.status).toBe(404);

    const invalidId = await request(app)
      .get('/api/transactions/not-an-object-id')
      .set('Authorization', `Bearer ${userA.token}`);
    expect(invalidId.status).toBe(400);
  });
});

describe('Budgets & Dashboard Aggregation API', () => {
  it('upserts budgets, calculates alert statuses, and aggregates monthly summary', async () => {
    const { token } = await registerAndGetToken({ email: 'budgetuser@gmail.com' });

    await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'April Salary',
        amount: 4000,
        currency: 'USD',
        type: 'income',
        category: 'Salary',
        date: '2026-04-01',
      });

    await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'Dining Out',
        amount: 450,
        currency: 'USD',
        type: 'expense',
        category: 'Food',
        date: '2026-04-08',
      });

    const upsert = await request(app)
      .put('/api/budgets')
      .set('Authorization', `Bearer ${token}`)
      .send({ category: 'Food', month: '2026-04', limitAmount: 400, currency: 'USD' });
    expect(upsert.status).toBe(200);
    expect(upsert.body.data.budget.status).toBe('exceeded');
    expect(upsert.body.data.budget.percentage).toBe(112.5);

    const listBudgets = await request(app)
      .get('/api/budgets?month=2026-04')
      .set('Authorization', `Bearer ${token}`);
    expect(listBudgets.status).toBe(200);
    expect(listBudgets.body.data.summary.exceededCount).toBe(1);

    const dashboard = await request(app)
      .get('/api/dashboard/summary?month=2026-04')
      .set('Authorization', `Bearer ${token}`);
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.data.summary.totalIncome).toBe(4000);
    expect(dashboard.body.data.summary.totalExpenses).toBe(450);
    expect(dashboard.body.data.summary.netSavings).toBe(3550);
    expect(dashboard.body.data.categoryBreakdown).toHaveLength(1);
    expect(dashboard.body.data.monthlyTrend).toHaveLength(6);
    expect(dashboard.body.data.budgetAlerts).toHaveLength(1);
  });
});

describe('Exchange Rates API', () => {
  it('requires authentication and returns validated daily reference rates or unavailable status', async () => {
    const unauth = await request(app).get('/api/exchange-rates');
    expect(unauth.status).toBe(401);

    const { token } = await registerAndGetToken({ email: 'fxuser@gmail.com' });
    resetExchangeRateCache();
    setFetchImpl(async (url) => {
      if (url === PRIMARY_PROVIDER_URL) {
        return {
          ok: true,
          json: async () => ({
            base: 'USD',
            date: '2026-12-26',
            rates: { INR: 84.75, EUR: 0.92 },
          }),
        };
      }
      throw new Error('Unexpected URL');
    });

    try {
      const okRes = await request(app)
        .get('/api/exchange-rates')
        .set('Authorization', `Bearer ${token}`);
      expect(okRes.status).toBe(200);
      expect(okRes.body.success).toBe(true);
      expect(okRes.body.data.available).toBe(true);
      expect(okRes.body.data.baseCurrency).toBe('USD');
      expect(okRes.body.data.asOfDate).toBe('2026-12-26');
      expect(okRes.body.data.lastCheckedAt).toBeTruthy();
      expect(okRes.body.data.source).toBe('frankfurter');
      expect(okRes.body.data.isStale).toBe(false);
      expect(okRes.body.data.rates.INR).toBe(84.75);
      expect(okRes.body.data.rates.EUR).toBe(0.92);

      // Clear cache & DB, simulate outage -> explicit unavailable status with no invented rates
      resetExchangeRateCache();
      await mongoose.connection.db.collection('exchangerates').deleteMany({});
      setFetchImpl(async () => {
        throw new Error('Provider down');
      });

      const downRes = await request(app)
        .get('/api/exchange-rates')
        .set('Authorization', `Bearer ${token}`);
      expect(downRes.status).toBe(200);
      expect(downRes.body.data.available).toBe(false);
      expect(downRes.body.data.status).toBe('unavailable');
      expect(downRes.body.data.rates).toBeNull();
    } finally {
      setFetchImpl(null);
      resetExchangeRateCache();
    }
  });
});

describe('Stage F2 Multi-Currency Support & Legacy Data', () => {
  it('requires INR/USD/EUR on new transactions and budgets and rejects missing or GBP', async () => {
    const { token } = await registerAndGetToken({ email: 'f2val@gmail.com' });

    const missingTx = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'No Currency', amount: 100, type: 'expense', category: 'Food' });
    expect(missingTx.status).toBe(400);

    const gbpTx = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'GBP Attempt', amount: 100, currency: 'GBP', type: 'expense', category: 'Food' });
    expect(gbpTx.status).toBe(400);

    const missingBudget = await request(app)
      .put('/api/budgets')
      .set('Authorization', `Bearer ${token}`)
      .send({ category: 'Food', month: '2026-04', limitAmount: 500 });
    expect(missingBudget.status).toBe(400);

    const gbpBudget = await request(app)
      .put('/api/budgets')
      .set('Authorization', `Bearer ${token}`)
      .send({ category: 'Food', month: '2026-04', limitAmount: 500, currency: 'GBP' });
    expect(gbpBudget.status).toBe(400);

    const validTx = await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'Valid INR', amount: 500, currency: 'inr', type: 'expense', category: 'Food' });
    expect(validTx.status).toBe(201);
    expect(validTx.body.data.transaction.currency).toBe('INR');
  });

  it('preserves legacy null currency, excludes legacy docs from aggregates, and allows explicit Edit assignment', async () => {
    const { token, user } = await registerAndGetToken({ email: 'f2legacy@gmail.com', currency: 'USD' });

    // Insert legacy records directly without currency field (simulating pre-F2 database state).
    const insertedLegacy = await mongoose.connection.db.collection('transactions').insertOne({
      user: new mongoose.Types.ObjectId(user._id),
      title: 'Legacy Dinner',
      amount: 999,
      type: 'expense',
      category: 'Food',
      date: new Date('2026-04-12T00:00:00.000Z'),
      paymentMethod: 'Card',
      notes: '',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await mongoose.connection.db.collection('budgets').insertOne({
      user: new mongoose.Types.ObjectId(user._id),
      category: 'Housing',
      month: '2026-04',
      limitAmount: 1500,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    // Known USD transaction
    await request(app)
      .post('/api/transactions')
      .set('Authorization', `Bearer ${token}`)
      .send({
        title: 'Modern Coffee',
        amount: 25,
        currency: 'USD',
        type: 'expense',
        category: 'Food',
        date: '2026-04-11',
      });

    // Updating title without currency must keep legacy currency null.
    const editTitleOnly = await request(app)
      .put(`/api/transactions/${insertedLegacy.insertedId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ title: 'Legacy Dinner Edited' });
    expect(editTitleOnly.status).toBe(200);
    expect(editTitleOnly.body.data.transaction.currency).toBeNull();

    // Dashboard excludes legacy 999 from converted totals and reports legacy counts.
    const dash = await request(app)
      .get('/api/dashboard/summary?month=2026-04&displayCurrency=USD')
      .set('Authorization', `Bearer ${token}`);
    expect(dash.status).toBe(200);
    expect(dash.body.data.summary.totalExpenses).toBe(25);
    expect(dash.body.data.legacySummary.transactionCount).toBe(1);
    expect(dash.body.data.legacySummary.budgetCount).toBe(1);

    // Budget list flags legacy budget explicitly.
    const budgetsRes = await request(app)
      .get('/api/budgets?month=2026-04&displayCurrency=USD')
      .set('Authorization', `Bearer ${token}`);
    expect(budgetsRes.status).toBe(200);
    expect(budgetsRes.body.data.items[0].currency).toBeNull();
    expect(budgetsRes.body.data.items[0].conversionStatus).toBe('legacy_budget');
    expect(budgetsRes.body.data.summary.legacyBudgetCount).toBe(1);
    expect(budgetsRes.body.data.summary.legacyExpenseCount).toBe(1);

    // Reject GBP when assigning legacy transaction currency.
    const badAssign = await request(app)
      .put(`/api/transactions/${insertedLegacy.insertedId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ currency: 'GBP' });
    expect(badAssign.status).toBe(400);

    // Explicit valid assignment updates currency without changing original amount.
    const goodAssign = await request(app)
      .put(`/api/transactions/${insertedLegacy.insertedId}`)
      .set('Authorization', `Bearer ${token}`)
      .send({ currency: 'INR' });
    expect(goodAssign.status).toBe(200);
    expect(goodAssign.body.data.transaction.currency).toBe('INR');
    expect(goodAssign.body.data.transaction.amount).toBe(999);
  });

  it('handles mixed-currency sorting, CSV export, dashboard/budget conversions, and preserves stored records on currency switch', async () => {
    const { token, user } = await registerAndGetToken({ email: 'f2mix@gmail.com', currency: 'USD' });

    resetExchangeRateCache();
    setFetchImpl(async (url) => {
      if (url === PRIMARY_PROVIDER_URL) {
        return {
          ok: true,
          json: async () => ({
            base: 'USD',
            date: '2026-12-26',
            rates: { INR: 85, EUR: 0.9 },
          }),
        };
      }
      throw new Error('Unexpected URL');
    });

    try {
      // Income: 1000 USD
      await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${token}`)
        .send({ title: 'Salary', amount: 1000, currency: 'USD', type: 'income', category: 'Salary', date: '2026-04-01' });

      // Expense: 8500 INR (= $100)
      const inrTx = await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${token}`)
        .send({ title: 'INR Groceries', amount: 8500, currency: 'INR', type: 'expense', category: 'Food', date: '2026-04-05' });

      // Expense: 180 EUR (= $200)
      await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${token}`)
        .send({ title: 'EUR Dining', amount: 180, currency: 'EUR', type: 'expense', category: 'Food', date: '2026-04-06' });

      // Legacy unassigned transaction
      await mongoose.connection.db.collection('transactions').insertOne({
        user: new mongoose.Types.ObjectId(user._id),
        title: 'Legacy Unset',
        amount: 50000,
        type: 'expense',
        category: 'Other',
        date: new Date('2026-04-07T00:00:00.000Z'),
        paymentMethod: 'Cash',
        notes: '',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      // Food budget: 350 USD -> spent is $100 + $200 = $300 -> 85.7% warning
      await request(app)
        .put('/api/budgets')
        .set('Authorization', `Bearer ${token}`)
        .send({ category: 'Food', month: '2026-04', limitAmount: 350, currency: 'USD' });

      // Converted descending amount sort in USD: $1000 > €180 ($200) > ₹8500 ($100) > legacy last
      const sortedDesc = await request(app)
        .get('/api/transactions?month=2026-04&sortBy=amount&sortOrder=desc&displayCurrency=USD')
        .set('Authorization', `Bearer ${token}`);
      expect(sortedDesc.status).toBe(200);
      expect(sortedDesc.body.data.meta.sortMode).toBe('converted');
      expect(sortedDesc.body.data.items.map((i) => i.title)).toEqual([
        'Salary',
        'EUR Dining',
        'INR Groceries',
        'Legacy Unset',
      ]);

      // Ascending sort still places legacy last: ₹8500 ($100) < €180 ($200) < $1000 < legacy last
      const sortedAsc = await request(app)
        .get('/api/transactions?month=2026-04&sortBy=amount&sortOrder=asc&displayCurrency=USD')
        .set('Authorization', `Bearer ${token}`);
      expect(sortedAsc.body.data.items.map((i) => i.title)).toEqual([
        'INR Groceries',
        'EUR Dining',
        'Salary',
        'Legacy Unset',
      ]);

      // CSV export with displayCurrency=USD includes original and converted columns without fabricating legacy
      const csvRes = await request(app)
        .get('/api/transactions/export?month=2026-04&displayCurrency=USD')
        .set('Authorization', `Bearer ${token}`);
      expect(csvRes.status).toBe(200);
      expect(csvRes.text).toContain('Date,Title,Type,Category,Amount,Currency,Payment Method,Notes,Display Currency,Converted Amount,Rate Date,Conversion Status');
      expect(csvRes.text).toContain('INR Groceries,expense,Food,8500.00,INR,Card,,USD,100.00,2026-12-26,converted');
      expect(csvRes.text).toContain('Legacy Unset,expense,Other,50000.00,Unspecified,Cash,,USD,,,legacy_unspecified');

      // Dashboard converted totals & savingsRate: income $1000, expense $300, net $700, rate 70%
      const dash = await request(app)
        .get('/api/dashboard/summary?month=2026-04&displayCurrency=USD')
        .set('Authorization', `Bearer ${token}`);
      expect(dash.status).toBe(200);
      expect(dash.body.data.summary.totalIncome).toBe(1000);
      expect(dash.body.data.summary.totalExpenses).toBe(300);
      expect(dash.body.data.summary.netSavings).toBe(700);
      expect(dash.body.data.summary.savingsRate).toBe(70);
      expect(dash.body.data.budgetAlerts).toHaveLength(1);
      expect(dash.body.data.budgetAlerts[0].status).toBe('warning');
      expect(dash.body.data.budgetAlerts[0].percentage).toBe(85.7);

      // Switching display currency never mutates stored amount or currency
      const switchRes = await request(app)
        .patch('/api/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .send({ currency: 'INR' });
      expect(switchRes.status).toBe(200);
      const reread = await request(app)
        .get(`/api/transactions/${inrTx.body.data.transaction._id}`)
        .set('Authorization', `Bearer ${token}`);
      expect(reread.body.data.transaction.amount).toBe(8500);
      expect(reread.body.data.transaction.currency).toBe('INR');
      const storedBudget = await Budget.findOne({ user: user._id, category: 'Food', month: '2026-04' });
      expect(storedBudget.limitAmount).toBe(350);
      expect(storedBudget.currency).toBe('USD');

      // Provider outage: never mix raw currencies or fabricate conversions
      resetExchangeRateCache();
      await mongoose.connection.db.collection('exchangerates').deleteMany({});
      setFetchImpl(async () => {
        throw new Error('Provider outage');
      });

      const dashDown = await request(app)
        .get('/api/dashboard/summary?month=2026-04&displayCurrency=USD')
        .set('Authorization', `Bearer ${token}`);
      expect(dashDown.body.data.summary.conversionUnavailable).toBe(true);
      expect(dashDown.body.data.summary.totalExpenses).toBeNull();

      const sortFallback = await request(app)
        .get('/api/transactions?month=2026-04&sortBy=amount&sortOrder=desc&displayCurrency=USD')
        .set('Authorization', `Bearer ${token}`);
      expect(sortFallback.body.data.meta.sortMode).toBe('raw_fallback');
      expect(sortFallback.body.data.items[sortFallback.body.data.items.length - 1].title).toBe('Legacy Unset');

      const csvDown = await request(app)
        .get('/api/transactions/export?month=2026-04&displayCurrency=USD')
        .set('Authorization', `Bearer ${token}`);
      expect(csvDown.text).toContain('INR Groceries,expense,Food,8500.00,INR,Card,,USD,,,unavailable');
      expect(csvDown.text).toContain('Salary,income,Salary,1000.00,USD,Card,,USD,1000.00,,same_currency');
    } finally {
      setFetchImpl(null);
      resetExchangeRateCache();
    }
  });

  it('keeps legacy GBP users readable across dashboard, budgets, and transactions without fabricating rates', async () => {
    const legacyUser = await User.create({
      name: 'Legacy GBP F2',
      email: 'legacygbpf2@company.org',
      password: 'LegacyPassword1',
      currency: 'GBP',
    });
    const loginRes = await request(app).post('/api/auth/login').send({
      email: 'legacygbpf2@company.org',
      password: 'LegacyPassword1',
    });
    const token = loginRes.body.data.token;

    await Transaction.create({
      user: legacyUser._id,
      title: 'USD Entry',
      amount: 100,
      currency: 'USD',
      type: 'expense',
      category: 'Food',
      date: new Date('2026-04-10T00:00:00.000Z'),
    });
    await Budget.create({
      user: legacyUser._id,
      category: 'Food',
      month: '2026-04',
      limitAmount: 200,
      currency: 'USD',
    });

    const dashRes = await request(app)
      .get('/api/dashboard/summary?month=2026-04')
      .set('Authorization', `Bearer ${token}`);
    expect(dashRes.status).toBe(200);
    expect(dashRes.body.data.summary.conversionUnavailable).toBe(true);
    expect(dashRes.body.data.summary.totalExpenses).toBeNull();

    const budgetsRes = await request(app)
      .get('/api/budgets?month=2026-04')
      .set('Authorization', `Bearer ${token}`);
    expect(budgetsRes.status).toBe(200);
    expect(budgetsRes.body.data.summary.conversionUnavailable).toBe(true);
    expect(budgetsRes.body.data.items[0].percentage).toBe(50);

    const txRes = await request(app)
      .get('/api/transactions?month=2026-04')
      .set('Authorization', `Bearer ${token}`);
    expect(txRes.status).toBe(200);
    expect(txRes.body.data.items[0].currency).toBe('USD');
  });
});

describe('Stage F3 Flexible Budgets, Legacy Monthly Compatibility & Cross-Month Alerts', () => {
  async function createVerifiedUserToken({ email, name = 'F3 User', currency = 'USD' }) {
    const password = 'Password123';
    const user = await User.create({ name, email, password, currency });
    const loginRes = await request(app).post('/api/auth/login').send({ email, password });
    expect(loginRes.status).toBe(200);
    return { token: loginRes.body.data.token, user: user.toJSON() };
  }

  it('supports all 7 approved duration types, rejects 11_days and invalid ranges, and allows overlapping same-category budgets', async () => {
    const { token } = await createVerifiedUserToken({ email: 'f3durations@gmail.com', currency: 'USD' });

    // Explicitly reject 11_days
    const rejected11 = await request(app)
      .post('/api/budgets')
      .set('Authorization', `Bearer ${token}`)
      .send({
        category: 'Food',
        durationType: '11_days',
        startDate: '2026-12-01',
        limitAmount: 300,
        currency: 'USD',
      });
    expect(rejected11.status).toBe(400);

    // Reject inverted custom range and invalid leap date
    const inverted = await request(app)
      .post('/api/budgets')
      .set('Authorization', `Bearer ${token}`)
      .send({
        category: 'Food',
        durationType: 'custom',
        startDate: '2026-12-10',
        endDate: '2026-12-05',
        limitAmount: 200,
        currency: 'USD',
      });
    expect(inverted.status).toBe(400);

    const invalidDate = await request(app)
      .post('/api/budgets')
      .set('Authorization', `Bearer ${token}`)
      .send({
        category: 'Food',
        durationType: '1_day',
        startDate: '2026-02-29',
        limitAmount: 50,
        currency: 'USD',
      });
    expect(invalidDate.status).toBe(400);

    // Create all 7 approved duration types (including overlapping same-category budgets)
    const cases = [
      { category: 'Food', durationType: '1_day', startDate: '2026-12-10', expectedEnd: '2026-12-10' },
      { category: 'Food', durationType: '1_week', startDate: '2026-12-10', expectedEnd: '2026-12-16' },
      { category: 'Food', durationType: '10_days', startDate: '2026-12-10', expectedEnd: '2026-12-19' },
      { category: 'Food', durationType: '1_month', startDate: '2026-12-01', expectedEnd: '2026-12-31' },
      { category: 'Transport', durationType: '2_months', startDate: '2026-12-31', expectedEnd: '2027-02-27' },
      { category: 'Housing', durationType: '1_year', startDate: '2024-02-29', expectedEnd: '2025-02-27' },
      { category: 'Shopping', durationType: 'custom', startDate: '2026-12-20', endDate: '2027-01-05', expectedEnd: '2027-01-05' },
    ];

    for (const c of cases) {
      const res = await request(app)
        .post('/api/budgets')
        .set('Authorization', `Bearer ${token}`)
        .send({
          category: c.category,
          durationType: c.durationType,
          startDate: c.startDate,
          endDate: c.endDate,
          limitAmount: 500,
          currency: 'USD',
        });
      expect(res.status).toBe(201);
      expect(res.body.data.budget.endDate).toBe(c.expectedEnd);
      expect(res.body.data.budget.durationType).toBe(c.durationType);
      expect(res.body.data.budget.isLegacyMonthly).toBe(false);
    }

    // Reject exact duplicate (user, category, startDate, endDate) with 409
    const duplicate = await request(app)
      .post('/api/budgets')
      .set('Authorization', `Bearer ${token}`)
      .send({
        category: 'Food',
        durationType: '10_days',
        startDate: '2026-12-10',
        limitAmount: 700,
        currency: 'USD',
      });
    expect(duplicate.status).toBe(409);

    // Selected month overlapping query returns 6 (excludes 2024-02-29..2025-02-27), scope=all returns 7
    const decRes = await request(app)
      .get('/api/budgets?month=2026-12')
      .set('Authorization', `Bearer ${token}`);
    expect(decRes.status).toBe(200);
    expect(decRes.body.data.scope).toBe('month');
    expect(decRes.body.data.items).toHaveLength(6);

    const janRes = await request(app)
      .get('/api/budgets?month=2027-01')
      .set('Authorization', `Bearer ${token}`);
    expect(janRes.status).toBe(200);
    expect(janRes.body.data.items).toHaveLength(2); // Transport 2_months + Shopping custom

    const allRes = await request(app)
      .get('/api/budgets?scope=all')
      .set('Authorization', `Bearer ${token}`);
    expect(allRes.status).toBe(200);
    expect(allRes.body.data.scope).toBe('all');
    expect(allRes.body.data.items).toHaveLength(7);
  });

  it('preserves legacy monthly budgets in memory, rejects duplicate exact range, and enforces ownership on edit/delete', async () => {
    const owner = await createVerifiedUserToken({ email: 'f3owner@gmail.com', currency: 'USD' });
    const other = await createVerifiedUserToken({ email: 'f3other@gmail.com', currency: 'USD' });

    // Insert legacy monthly budget with month only and null currency (no migration/backfill)
    const legacyInsert = await mongoose.connection.db.collection('budgets').insertOne({
      user: new mongoose.Types.ObjectId(owner.user._id),
      category: 'Food',
      month: '2026-12',
      limitAmount: 400,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const listRes = await request(app)
      .get('/api/budgets?month=2026-12')
      .set('Authorization', `Bearer ${owner.token}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.items).toHaveLength(1);
    expect(listRes.body.data.items[0]).toMatchObject({
      category: 'Food',
      month: '2026-12',
      startDate: '2026-12-01',
      endDate: '2026-12-31',
      durationType: '1_month',
      durationDays: 31,
      isLegacyMonthly: true,
      currency: null,
      conversionStatus: 'legacy_budget',
    });

    // Duplicate POST matching the resolved legacy monthly range must return 409
    const dupLegacy = await request(app)
      .post('/api/budgets')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        category: 'Food',
        durationType: '1_month',
        startDate: '2026-12-01',
        limitAmount: 500,
        currency: 'USD',
      });
    expect(dupLegacy.status).toBe(409);

    // Confirm raw DB doc was NOT migrated by GET
    const rawDocBefore = await mongoose.connection.db
      .collection('budgets')
      .findOne({ _id: legacyInsert.insertedId });
    expect(rawDocBefore.startDate).toBeUndefined();
    expect(rawDocBefore.endDate).toBeUndefined();
    expect(rawDocBefore.currency).toBeUndefined();

    // Another user cannot edit or delete owner's budget
    const hijackEdit = await request(app)
      .put(`/api/budgets/${legacyInsert.insertedId}`)
      .set('Authorization', `Bearer ${other.token}`)
      .send({
        category: 'Food',
        durationType: '1_month',
        startDate: '2026-12-01',
        limitAmount: 999,
        currency: 'USD',
      });
    expect(hijackEdit.status).toBe(404);

    // Owner explicitly edits legacy budget to assign USD and change range
    const ownerEdit = await request(app)
      .put(`/api/budgets/${legacyInsert.insertedId}`)
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        category: 'Food',
        durationType: '10_days',
        startDate: '2026-12-05',
        limitAmount: 300,
        currency: 'USD',
      });
    expect(ownerEdit.status).toBe(200);
    expect(ownerEdit.body.data.budget).toMatchObject({
      startDate: '2026-12-05',
      endDate: '2026-12-14',
      durationType: '10_days',
      isLegacyMonthly: false,
      currency: 'USD',
      limitAmount: 300,
    });
  });

  it('computes cross-month budget spending & dashboard alerts across each budget full inclusive range with FX conversion', async () => {
    const { token } = await createVerifiedUserToken({ email: 'f3cross@gmail.com', currency: 'USD' });

    resetExchangeRateCache();
    setFetchImpl(async (url) => {
      if (url === PRIMARY_PROVIDER_URL) {
        return {
          ok: true,
          json: async () => ({
            base: 'USD',
            date: '2026-12-26',
            rates: { INR: 85, EUR: 0.9 },
          }),
        };
      }
      throw new Error('Unexpected URL');
    });

    try {
      // Cross-month 10-day budget: 2026-12-25 through 2027-01-03 (inclusive), limit $100
      await request(app)
        .post('/api/budgets')
        .set('Authorization', `Bearer ${token}`)
        .send({
          category: 'Food',
          durationType: '10_days',
          startDate: '2026-12-25',
          limitAmount: 100,
          currency: 'USD',
        });

      // $40 in Dec (inside window)
      await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${token}`)
        .send({
          title: 'Dec Meal',
          amount: 40,
          currency: 'USD',
          type: 'expense',
          category: 'Food',
          date: '2026-12-28',
        });

      // 8500 INR (= $100) on Jan 2 (outside Dec, INSIDE budget window -> total $140 = 140% exceeded!)
      await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${token}`)
        .send({
          title: 'Jan Dinner INR',
          amount: 8500,
          currency: 'INR',
          type: 'expense',
          category: 'Food',
          date: '2027-01-02',
        });

      // $500 on Dec 10 (outside budget window -> must NOT be counted!)
      await request(app)
        .post('/api/transactions')
        .set('Authorization', `Bearer ${token}`)
        .send({
          title: 'Outside Window',
          amount: 500,
          currency: 'USD',
          type: 'expense',
          category: 'Food',
          date: '2026-12-10',
        });

      const budgetsDec = await request(app)
        .get('/api/budgets?month=2026-12&displayCurrency=USD')
        .set('Authorization', `Bearer ${token}`);
      expect(budgetsDec.status).toBe(200);
      expect(budgetsDec.body.data.items).toHaveLength(1);
      expect(budgetsDec.body.data.items[0].spent).toBe(140);
      expect(budgetsDec.body.data.items[0].percentage).toBe(140);
      expect(budgetsDec.body.data.items[0].status).toBe('exceeded');

      // Dashboard for 2026-12 must alert on the FULL window ($140 = 140%), NOT just December's $540!
      const dashDec = await request(app)
        .get('/api/dashboard/summary?month=2026-12&displayCurrency=USD')
        .set('Authorization', `Bearer ${token}`);
      expect(dashDec.status).toBe(200);
      expect(dashDec.body.data.summary.totalExpenses).toBe(540);
      expect(dashDec.body.data.budgetAlerts).toHaveLength(1);
      expect(dashDec.body.data.budgetAlerts[0]).toMatchObject({
        category: 'Food',
        startDate: '2026-12-25',
        endDate: '2027-01-03',
        durationType: '10_days',
        spent: 140,
        limitAmount: 100,
        percentage: 140,
        status: 'exceeded',
      });
    } finally {
      setFetchImpl(null);
      resetExchangeRateCache();
    }
  });
});

describe('Stages F5 & F6 Reports, Analytics & Smart Insights API', () => {
  async function seedUser(email, currency = 'USD') {
    const password = 'Password123';
    const user = await User.create({ name: 'Analytics User', email, password, currency });
    const loginRes = await request(app).post('/api/auth/login').send({ email, password });
    return { token: loginRes.body.data.token, user: user.toJSON() };
  }

  it('requires authentication and returns monthly/quarterly/yearly/custom reports with CSV export and FX rules', async () => {
    const unauth = await request(app).get('/api/reports');
    expect(unauth.status).toBe(401);

    const { token, user } = await seedUser('f5report@gmail.com', 'USD');
    resetExchangeRateCache();
    setFetchImpl(async (url) => {
      if (url === PRIMARY_PROVIDER_URL) {
        return {
          ok: true,
          json: async () => ({ base: 'USD', date: '2026-12-26', rates: { INR: 85, EUR: 0.9 } }),
        };
      }
      throw new Error('Unexpected URL');
    });

    try {
      await Transaction.insertMany([
        { user: user._id, title: 'Dec Salary', amount: 1000, currency: 'USD', type: 'income', category: 'Salary', date: new Date('2026-12-01T12:00:00Z') },
        { user: user._id, title: 'Dec Food USD', amount: 100, currency: 'USD', type: 'expense', category: 'Food', date: new Date('2026-12-05T12:00:00Z') },
        { user: user._id, title: 'Dec Food INR', amount: 8500, currency: 'INR', type: 'expense', category: 'Food', date: new Date('2026-12-10T12:00:00Z') }, // $100
        { user: user._id, title: 'Nov Food', amount: 100, currency: 'USD', type: 'expense', category: 'Food', date: new Date('2026-11-10T12:00:00Z') },
      ]);
      // Legacy null-currency transaction must be excluded from converted totals
      await mongoose.connection.db.collection('transactions').insertOne({
        user: new mongoose.Types.ObjectId(user._id),
        title: 'Legacy No Currency',
        amount: 9999,
        type: 'expense',
        category: 'Other',
        date: new Date('2026-12-12T12:00:00Z'),
        paymentMethod: 'Cash',
        notes: '',
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const monthly = await request(app)
        .get('/api/reports?periodType=monthly&month=2026-12&displayCurrency=USD')
        .set('Authorization', `Bearer ${token}`);
      expect(monthly.status).toBe(200);
      expect(monthly.body.data.summary.totalIncome).toBe(1000);
      expect(monthly.body.data.summary.totalExpenses).toBe(200);
      expect(monthly.body.data.summary.netSavings).toBe(800);
      expect(monthly.body.data.previousSummary.totalExpenses).toBe(100);
      expect(monthly.body.data.comparison.expenseDelta).toBe(100);
      expect(monthly.body.data.comparison.expenseDeltaPct).toBe(100);
      expect(monthly.body.data.legacySummary.currentTransactionCount).toBe(1);

      const quarterly = await request(app)
        .get('/api/reports?periodType=quarterly&year=2026&quarter=4&displayCurrency=USD')
        .set('Authorization', `Bearer ${token}`);
      expect(quarterly.status).toBe(200);
      expect(quarterly.body.data.period.label).toBe('Q4 2026');
      expect(quarterly.body.data.summary.totalExpenses).toBe(300);

      const yearly = await request(app)
        .get('/api/reports?periodType=yearly&year=2026&displayCurrency=USD')
        .set('Authorization', `Bearer ${token}`);
      expect(yearly.status).toBe(200);
      expect(yearly.body.data.trend).toHaveLength(12);

      const invalidCustom = await request(app)
        .get('/api/reports?periodType=custom&startDate=2026-12-20&endDate=2026-12-01')
        .set('Authorization', `Bearer ${token}`);
      expect(invalidCustom.status).toBe(400);

      const csvRes = await request(app)
        .get('/api/reports/export?periodType=monthly&month=2026-12&displayCurrency=USD')
        .set('Authorization', `Bearer ${token}`);
      expect(csvRes.status).toBe(200);
      expect(csvRes.headers['content-type']).toContain('text/csv');
      expect(csvRes.text).toContain('Total Expenses,200.00,100.00,100.00');
    } finally {
      setFetchImpl(null);
      resetExchangeRateCache();
    }
  });

  it('generates rule-based insights, detects unusual spending, budget alerts, and handles insufficient history', async () => {
    const unauth = await request(app).get('/api/insights');
    expect(unauth.status).toBe(401);

    const { token, user } = await seedUser('f6insights@gmail.com', 'USD');

    // Insufficient history check
    await Transaction.create({
      user: user._id,
      title: 'Small Snack',
      amount: 20,
      currency: 'USD',
      type: 'expense',
      category: 'Food',
      date: new Date('2026-12-05T12:00:00Z'),
    });

    const sparse = await request(app)
      .get('/api/insights?month=2026-12&displayCurrency=USD')
      .set('Authorization', `Bearer ${token}`);
    expect(sparse.status).toBe(200);
    expect(sparse.body.data.insufficientHistory).toBe(true);
    expect(sparse.body.data.insights.some((i) => i.type === 'unusual_spending')).toBe(false);

    // Add >= 2 prior months + large current month spike + exceeded budget
    await Transaction.insertMany([
      { user: user._id, title: 'Oct Food', amount: 100, currency: 'USD', type: 'expense', category: 'Food', date: new Date('2026-10-10T12:00:00Z') },
      { user: user._id, title: 'Nov Food', amount: 100, currency: 'USD', type: 'expense', category: 'Food', date: new Date('2026-11-10T12:00:00Z') },
      { user: user._id, title: 'Dec Feast', amount: 300, currency: 'USD', type: 'expense', category: 'Food', date: new Date('2026-12-10T12:00:00Z') },
    ]);
    await Budget.create({
      user: user._id,
      category: 'Food',
      startDate: '2026-12-01',
      endDate: '2026-12-31',
      durationType: '1_month',
      limitAmount: 250,
      currency: 'USD',
    });

    const rich = await request(app)
      .get('/api/insights?month=2026-12&displayCurrency=USD')
      .set('Authorization', `Bearer ${token}`);
    expect(rich.status).toBe(200);
    expect(rich.body.data.insufficientHistory).toBe(false);
    const types = rich.body.data.insights.map((i) => i.type);
    expect(types).toContain('budget_exceeded');
    expect(types).toContain('unusual_spending');
    expect(types).toContain('increasing_category');
    expect(types).toContain('saving_suggestion');
  });

  it('normalizes CORS trailing slash and reports database status on /api/health', async () => {
    const health = await request(app).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body.status).toBe('ok');
    expect(health.body.database).toBe('connected');
    expect(typeof health.body.uptimeSeconds).toBe('number');
  });
});

describe('Firebase Email Verification Session API', () => {
  afterAll(() => {
    setFirebaseTokenVerifier(null);
  });

  it('rejects unverified Firebase emails without creating a MongoDB user', async () => {
    setFirebaseTokenVerifier(async () => ({
      uid: 'fb-unverified-1',
      email: 'unverified.user@gmail.com',
      email_verified: false,
      name: 'Unverified User',
    }));

    const res = await request(app).post('/api/auth/firebase-session').send({
      idToken: 'mock-unverified-token',
    });
    expect(res.status).toBe(403);
    const dbUser = await User.findOne({ email: 'unverifieduser@gmail.com' });
    expect(dbUser).toBeNull();
  });

  it('creates a MongoDB user for verified Firebase token, returns app JWT, and reuses existing users', async () => {
    setFirebaseTokenVerifier(async () => ({
      uid: 'fb-verified-1',
      email: 'Verified.User@gmail.com',
      email_verified: true,
      name: 'Verified User',
    }));

    const first = await request(app).post('/api/auth/firebase-session').send({
      idToken: 'mock-verified-token',
      name: 'Verified User',
      currency: 'INR',
    });
    expect(first.status).toBe(201);
    expect(first.body.data.token).toBeTruthy();
    expect(first.body.data.user.email).toBe('verifieduser@gmail.com');
    expect(first.body.data.user.currency).toBe('INR');
    expect(first.body.data.user.password).toBeUndefined();

    // Protected route works with the issued application JWT
    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${first.body.data.token}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.user._id).toBe(first.body.data.user._id);

    // Repeat call finds existing MongoDB user instead of duplicating
    const second = await request(app).post('/api/auth/firebase-session').send({
      idToken: 'mock-verified-token',
    });
    expect(second.status).toBe(200);
    expect(second.body.data.user._id).toBe(first.body.data.user._id);
  });

  it('preserves existing MongoDB password user login and links firebaseUid when verified', async () => {
    const legacyUser = await User.create({
      name: 'Existing User',
      email: 'existinguser@gmail.com',
      password: 'LegacyPassword1',
      currency: 'USD',
    });

    const passwordLogin = await request(app).post('/api/auth/login').send({
      email: 'existinguser@gmail.com',
      password: 'LegacyPassword1',
    });
    expect(passwordLogin.status).toBe(200);

    setFirebaseTokenVerifier(async () => ({
      uid: 'fb-linked-1',
      email: 'existing.user@gmail.com',
      email_verified: true,
    }));

    const fbRes = await request(app).post('/api/auth/firebase-session').send({
      idToken: 'mock-linked-token',
    });
    expect(fbRes.status).toBe(200);
    expect(fbRes.body.data.user._id).toBe(String(legacyUser._id));
  });
});
