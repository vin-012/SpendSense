import React, { useEffect, useState, useRef, useMemo } from 'react';
import Modal from './Modal';
import { EXPENSE_CATEGORIES } from '../constants/categories';
import { SUPPORTED_CURRENCIES, isSupportedCurrency, normalizeCurrencyCode } from '../constants/currencies';
import { useCurrency } from '../context/CurrencyContext';
import {
  BUDGET_DURATION_OPTIONS,
  computeBudgetEndDate,
  formatBudgetRangeLabel,
  getInclusiveDayCount,
  isValidDateString,
} from '../utils/format';

export default function BudgetModal({ isOpen, month, budget, onClose, onSave }) {
  const { displayCurrency } = useCurrency();
  const displayCurrencyRef = useRef(displayCurrency);
  displayCurrencyRef.current = displayCurrency;

  const [category, setCategory] = useState('Food');
  const [durationType, setDurationType] = useState('1_month');
  const [startDate, setStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');
  const [limitAmount, setLimitAmount] = useState('');
  const [currency, setCurrency] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Initialize once on modal open / target budget change; sidebar currency changes never alter open form.
  useEffect(() => {
    if (!isOpen) return;
    if (budget) {
      const existingCurrency = normalizeCurrencyCode(budget.currency);
      const nextDuration = budget.durationType || '1_month';
      const nextStart = budget.startDate || `${month}-01`;
      const nextEnd =
        budget.endDate || computeBudgetEndDate(nextStart, nextDuration, budget.endDate || '');
      setCategory(budget.category);
      setDurationType(nextDuration);
      setStartDate(nextStart);
      setCustomEndDate(nextEnd);
      setLimitAmount(String(budget.originalLimitAmount ?? budget.limitAmount ?? ''));
      setCurrency(isSupportedCurrency(existingCurrency) ? existingCurrency : '');
    } else {
      const defaultStart = /^\d{4}-\d{2}$/.test(month || '') ? `${month}-01` : '';
      const activeDisplay = normalizeCurrencyCode(displayCurrencyRef.current);
      setCategory('Food');
      setDurationType('1_month');
      setStartDate(defaultStart);
      setCustomEndDate(defaultStart ? computeBudgetEndDate(defaultStart, '1_month') : '');
      setLimitAmount('');
      // Legacy GBP users start with a blank selection and must explicitly pick INR, USD, or EUR.
      setCurrency(isSupportedCurrency(activeDisplay) ? activeDisplay : '');
    }
    setError('');
  }, [isOpen, budget, month]);

  const resolvedEndDate = useMemo(() => {
    if (!isValidDateString(startDate)) return '';
    return computeBudgetEndDate(startDate, durationType, customEndDate);
  }, [startDate, durationType, customEndDate]);

  const resolvedDayCount = useMemo(() => {
    if (!resolvedEndDate) return null;
    return getInclusiveDayCount(startDate, resolvedEndDate);
  }, [startDate, resolvedEndDate]);

  const isLegacyMissingCurrency = Boolean(budget && !normalizeCurrencyCode(budget.currency));

  async function handleSubmit(e) {
    e.preventDefault();
    const numericLimit = Number(limitAmount);
    if (!limitAmount || Number.isNaN(numericLimit) || numericLimit < 1) {
      setError('Enter a budget limit of at least 1.');
      return;
    }
    if (!isSupportedCurrency(currency)) {
      setError('Select the budget currency (INR, USD, or EUR).');
      return;
    }
    if (!isValidDateString(startDate)) {
      setError('Select a valid start date (YYYY-MM-DD).');
      return;
    }
    if (durationType === 'custom') {
      if (!isValidDateString(customEndDate)) {
        setError('Select a valid end date for the custom date range.');
        return;
      }
      if (customEndDate < startDate) {
        setError('End date must be on or after the start date.');
        return;
      }
    }
    if (!resolvedEndDate) {
      setError('Could not calculate a valid budget date range.');
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      await onSave(
        {
          category,
          durationType,
          startDate,
          endDate: durationType === 'custom' ? customEndDate : resolvedEndDate,
          limitAmount: numericLimit,
          currency: normalizeCurrencyCode(currency),
        },
        budget?._id || null
      );
      onClose();
    } catch (err) {
      setError(err.message || 'Could not save budget.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      isOpen={isOpen}
      title={budget ? `Edit ${budget.category} budget` : 'Create budget'}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </button>
          <button type="submit" form="budget-form" className="btn btn-primary" disabled={submitting}>
            {submitting ? 'Saving...' : budget ? 'Save changes' : 'Create budget'}
          </button>
        </>
      }
    >
      <form id="budget-form" className="form-stack" onSubmit={handleSubmit} noValidate>
        <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>
          Set a spending target for any approved duration. Multiple and overlapping budgets per
          category are allowed; exact duplicate date ranges are rejected.
        </p>

        {isLegacyMissingCurrency && (
          <div className="conversion-banner conversion-banner-info" role="status">
            <span>
              Legacy budget: no original currency was stored. Select the true currency for this
              budget limit before saving (the amount will not be converted).
            </span>
          </div>
        )}

        {budget?.isLegacyMonthly && (
          <div className="conversion-banner conversion-banner-info" role="status">
            <span>
              Legacy monthly budget resolved to {formatBudgetRangeLabel(budget.startDate, budget.endDate)}.
              Saving will update this budget with its explicit date range.
            </span>
          </div>
        )}

        {error && <div className="error-banner" style={{ marginBottom: 0 }}>{error}</div>}

        <div className="field">
          <label htmlFor="budget-category">Expense category</label>
          <select
            id="budget-category"
            className="select"
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            {EXPENSE_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label htmlFor="budget-duration">Duration</label>
          <select
            id="budget-duration"
            className="select"
            value={durationType}
            onChange={(e) => {
              const next = e.target.value;
              setDurationType(next);
              if (next === 'custom' && !customEndDate && resolvedEndDate) {
                setCustomEndDate(resolvedEndDate);
              } else if (next !== 'custom' && isValidDateString(startDate)) {
                setCustomEndDate(computeBudgetEndDate(startDate, next));
              }
            }}
          >
            {BUDGET_DURATION_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="form-row">
          <div className="field">
            <label htmlFor="budget-start-date">Start date</label>
            <input
              id="budget-start-date"
              className="input"
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="budget-end-date">End date</label>
            <input
              id="budget-end-date"
              className="input"
              type="date"
              value={durationType === 'custom' ? customEndDate : resolvedEndDate}
              min={startDate || undefined}
              disabled={durationType !== 'custom'}
              onChange={(e) => setCustomEndDate(e.target.value)}
            />
          </div>
        </div>

        {resolvedEndDate && (
          <div className="budget-range-preview" role="status">
            <span>
              Range: <strong>{formatBudgetRangeLabel(startDate, resolvedEndDate)}</strong>
            </span>
            {resolvedDayCount !== null && (
              <span>
                {resolvedDayCount} day{resolvedDayCount === 1 ? '' : 's'} (inclusive)
              </span>
            )}
          </div>
        )}

        <div className="form-row">
          <div className="field">
            <label htmlFor="budget-limit">Budget limit</label>
            <input
              id="budget-limit"
              className="input"
              type="number"
              min="1"
              step="1"
              placeholder="e.g., 500"
              value={limitAmount}
              onChange={(e) => setLimitAmount(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="budget-currency">Currency</label>
            <select
              id="budget-currency"
              className="select"
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
            >
              <option value="">Select currency...</option>
              {SUPPORTED_CURRENCIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </form>
    </Modal>
  );
}
