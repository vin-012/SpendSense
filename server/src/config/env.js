const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

function toPositiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT) || 5000,
  mongoUri: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/spendsense',
  jwtSecret: process.env.JWT_SECRET || 'dev_only_change_this_secret_in_production',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  clientUrl: process.env.CLIENT_URL || 'http://localhost:5173',
  demoEmail: (process.env.DEMO_EMAIL || '').trim().toLowerCase(),
  demoPassword: process.env.DEMO_PASSWORD || '',
  resendApiKey: (process.env.RESEND_API_KEY || '').trim(),
  emailFrom: (process.env.EMAIL_FROM || '').trim(),
  otpSecret: process.env.OTP_SECRET || '',
  otpTtlMinutes: toPositiveInt(process.env.OTP_TTL_MINUTES, 10),
  otpResendCooldownSeconds: toPositiveInt(process.env.OTP_RESEND_COOLDOWN_SECONDS, 60),
  otpMaxAttempts: toPositiveInt(process.env.OTP_MAX_ATTEMPTS, 5),
  firebaseProjectId: (process.env.FIREBASE_PROJECT_ID || '').trim(),
  firebaseClientEmail: (process.env.FIREBASE_CLIENT_EMAIL || '').trim(),
  firebasePrivateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
};

if (env.nodeEnv === 'production' && !process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET environment variable must be set in production.');
}

module.exports = env;
