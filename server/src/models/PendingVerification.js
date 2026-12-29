const mongoose = require('mongoose');
const { SUPPORTED_CURRENCIES } = require('../constants/currencies');

const pendingVerificationSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: [true, 'Canonical email is required'],
      unique: true,
      lowercase: true,
      trim: true,
    },
    deliveryEmail: {
      type: String,
      required: [true, 'Delivery email is required'],
      lowercase: true,
      trim: true,
    },
    name: {
      type: String,
      required: [true, 'Name is required'],
      trim: true,
      minlength: [2, 'Name must be at least 2 characters'],
      maxlength: [80, 'Name must not exceed 80 characters'],
    },
    passwordHash: {
      type: String,
      required: [true, 'Password hash is required'],
    },
    currency: {
      type: String,
      default: 'USD',
      enum: SUPPORTED_CURRENCIES,
    },
    otpHash: {
      type: String,
      required: [true, 'OTP hash is required'],
    },
    expiresAt: {
      type: Date,
      required: [true, 'Expiration timestamp is required'],
    },
    resendAvailableAt: {
      type: Date,
      required: [true, 'Resend availability timestamp is required'],
    },
    attempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    maxAttempts: {
      type: Number,
      default: 5,
      min: 1,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete ret.passwordHash;
        delete ret.otpHash;
        delete ret.__v;
        return ret;
      },
    },
  }
);

pendingVerificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('PendingVerification', pendingVerificationSchema);
