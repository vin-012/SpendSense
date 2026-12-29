const mongoose = require('mongoose');

const exchangeRateSchema = new mongoose.Schema(
  {
    baseCurrency: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      enum: ['USD'],
      default: 'USD',
    },
    rates: {
      USD: { type: Number, required: true, min: 0.000001 },
      INR: { type: Number, required: true, min: 0.000001 },
      EUR: { type: Number, required: true, min: 0.000001 },
    },
    // Provider's published reference date (YYYY-MM-DD); never invented.
    asOfDate: {
      type: String,
      required: true,
      match: [/^\d{4}-\d{2}-\d{2}$/, 'asOfDate must follow YYYY-MM-DD format'],
    },
    source: {
      type: String,
      required: true,
      enum: ['frankfurter', 'open_er_api'],
    },
    // Timestamp of the last REAL successful provider fetch (never updated on failed checks).
    lastCheckedAt: {
      type: Date,
      required: true,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete ret.__v;
        return ret;
      },
    },
  }
);

module.exports = mongoose.model('ExchangeRate', exchangeRateSchema);
