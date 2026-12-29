import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { Plus, Target, Pencil, Trash2, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { api } from '../api/client';
import { useCurrency } from '../context/CurrencyContext';
import { useToast } from '../context/ToastContext';
import {
  BUDGET_DURATION_LABELS,
  formatBudgetRangeLabel,
  formatCurrency,
  formatRawAmount,
  getCurrentMonth,
} from '../utils/format';
import { computeBudgetsViewModel } from '../utils/currencyConversion';
import { getCategoryColor } from '../constants/categories';
import MonthPicker from '../components/MonthPicker';
import StatCard from '../components/StatCard';
import ConversionNotice from '../components/ConversionNotice';
import BudgetModal from '../components/BudgetModal';
import ConfirmDialog from '../components/ConfirmDialog';
import { LoadingSpinner, EmptyState, ErrorBanner } from '../components/Feedback';

const STATUS_LABEL = {
  on_track: 'On track',
  warning: 'Warning',
  exceeded: 'Exceeded',
  legacy_budget: 'Legacy · Currency unset',
  unsupported_currency: 'Legacy currency',
  unavailable: 'Unavailable',
};

export default function BudgetsPage() {
  const { displayCurrency, hasLegacyCurrency, rateState, ratesLoading, refreshRates } = useCurrency();
  const { showToast } = useToast();

  const [month, setMonth] = useState(getCurrentMonth());
  const [scope, setScope] = useState('month');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [editingBudget, setEditingBudget] = useState(null);
  const [deletingBudget, setDeletingBudget] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const loadBudgets = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.getBudgets(month, { scope });
      setData(res.data);
    } catch (err) {
      setError(err.message || 'Failed to load budgets.');
    } finally {
      setLoading(false);
    }
  }, [month, scope]);

  useEffect(() => {
    loadBudgets();
  }, [loadBudgets]);

  async function handleSave(payload, budgetId) {
    if (budgetId) {
      await api.updateBudget(budgetId, payload);
      showToast(`Budget updated for ${payload.category}.`);
    } else {
      await api.createBudget(payload);
      showToast(`Budget created for ${payload.category}.`);
    }
    loadBudgets();
  }

  async function handleDelete() {
    if (!deletingBudget) return;
    setDeleting(true);
    try {
      await api.deleteBudget(deletingBudget._id);
      showToast('Budget deleted.');
      setDeletingBudget(null);
      loadBudgets();
    } catch (err) {
      showToast(err.message || 'Could not delete budget.', 'error');
    } finally {
      setDeleting(false);
    }
  }

  const view = useMemo(
    () => (data ? computeBudgetsViewModel(data, displayCurrency, rateState) : null),
    [data, displayCurrency, rateState]
  );

  const items = view?.items || [];
  const summary = view?.summary || {
    limitAmount: 0,
    spent: 0,
    remaining: 0,
    percentage: 0,
    exceededCount: 0,
    warningCount: 0,
    count: 0,
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Budgets</h1>
          <p className="page-subtitle">
            Set flexible spending limits across daily, weekly, 10-day, monthly, 2-month, yearly, or
            custom ranges.
          </p>
        </div>
        <div className="header-actions">
          <div className="scope-toggle" role="group" aria-label="Budget view scope">
            <button
              type="button"
              className={scope === 'month' ? 'active' : ''}
              onClick={() => setScope('month')}
            >
              Selected month
            </button>
            <button
              type="button"
              className={scope === 'all' ? 'active' : ''}
              onClick={() => setScope('all')}
            >
              All budgets
            </button>
          </div>
          {scope === 'month' && <MonthPicker month={month} onChange={setMonth} />}
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setEditingBudget(null);
              setModalOpen(true);
            }}
          >
            <Plus size={16} />
            Set budget
          </button>
        </div>
      </div>

      <ErrorBanner message={error} onRetry={loadBudgets} />

      {view && (
        <ConversionNotice
          hasLegacyDisplay={hasLegacyCurrency}
          conversionUnavailable={view.conversionUnavailable}
          usedStaleRates={view.usedStaleRates}
          rateState={rateState}
          ratesLoading={ratesLoading}
          onRetryRates={refreshRates}
          legacyTransactionCount={view.excludedLegacyExpenseCount}
          legacyBudgetCount={view.excludedLegacyBudgetCount}
          legacyLabel="excluded from converted budget calculations"
        />
      )}

      {loading && !data ? (
        <div className="card">
          <LoadingSpinner label="Loading budgets..." />
        </div>
      ) : (
        <>
          <div className="stats-grid">
            <StatCard
              label="Total Budgeted"
              value={
                summary.limitAmount === null
                  ? 'Unavailable'
                  : formatCurrency(summary.limitAmount, displayCurrency)
              }
              meta={`${summary.count} budget${summary.count === 1 ? '' : 's'} shown`}
              icon={Target}
              tone="primary"
            />
            <StatCard
              label="Spent Against Budgets"
              value={
                summary.spent === null
                  ? 'Unavailable'
                  : formatCurrency(summary.spent, displayCurrency)
              }
              meta={
                summary.percentage === null
                  ? 'Exchange rates required'
                  : `${summary.percentage}% of total limit used`
              }
              icon={AlertTriangle}
              tone={
                summary.percentage === null
                  ? 'warning'
                  : summary.percentage >= 100
                    ? 'expense'
                    : summary.percentage >= 80
                      ? 'warning'
                      : 'income'
              }
            />
            <StatCard
              label="Remaining Budget"
              value={
                summary.remaining === null
                  ? 'Unavailable'
                  : formatCurrency(summary.remaining, displayCurrency)
              }
              meta={
                summary.remaining === null
                  ? 'Conversion unavailable'
                  : summary.remaining < 0
                    ? 'Over total budget limit'
                    : 'Available to spend'
              }
              icon={CheckCircle2}
              tone={
                summary.remaining === null
                  ? 'warning'
                  : summary.remaining < 0
                    ? 'expense'
                    : 'income'
              }
            />
            <StatCard
              label="At Risk / Exceeded"
              value={`${summary.warningCount + summary.exceededCount}`}
              meta={`${summary.exceededCount} exceeded · ${summary.warningCount} warning`}
              icon={AlertTriangle}
              tone="warning"
            />
          </div>

          {items.length === 0 ? (
            <div className="card">
              <EmptyState
                icon={Target}
                title={
                  scope === 'all'
                    ? 'No budgets configured yet'
                    : 'No budgets overlap this month'
                }
                description="Create spending limits for any category and duration (1 day, 1 week, 10 days, 1 month, 2 months, 1 year, or custom range)."
                action={
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => {
                      setEditingBudget(null);
                      setModalOpen(true);
                    }}
                  >
                    <Plus size={15} /> Create first budget
                  </button>
                }
              />
            </div>
          ) : (
            <div className="budget-grid">
              {items.map((budget) => {
                const isLegacy = budget.conversionStatus === 'legacy_budget';
                const isUnsupported = budget.conversionStatus === 'unsupported_currency';
                const isUnavailable = budget.conversionStatus === 'unavailable';
                const isComputed = !isLegacy && !isUnsupported && !isUnavailable;
                const cardCurrency = budget.displayCurrency || budget.currency || displayCurrency;
                const badgeClass =
                  isLegacy || isUnsupported || isUnavailable ? 'warning' : budget.status;

                return (
                  <div className="card budget-card" key={budget._id}>
                    <div className="budget-card-head">
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <span
                            className="dot"
                            style={{
                              backgroundColor: getCategoryColor(budget.category),
                              width: 10,
                              height: 10,
                            }}
                          />
                          <h3 style={{ fontSize: 15, fontWeight: 700 }}>{budget.category}</h3>
                        </div>
                        <span className={`badge badge-${badgeClass}`} style={{ width: 'fit-content' }}>
                          {isComputed
                            ? `${STATUS_LABEL[budget.status]} · ${budget.percentage}%`
                            : STATUS_LABEL[budget.conversionStatus] || 'Unavailable'}
                        </span>
                        {budget.startDate && budget.endDate && (
                          <div className="budget-period-meta">
                            <span>{formatBudgetRangeLabel(budget.startDate, budget.endDate)}</span>
                            <span className="budget-period-pill">
                              {BUDGET_DURATION_LABELS[budget.durationType] || 'Custom'}
                              {budget.isLegacyMonthly ? ' · Legacy' : ''}
                            </span>
                          </div>
                        )}
                      </div>

                      <div style={{ display: 'flex', gap: 2 }}>
                        <button
                          type="button"
                          className="btn-icon"
                          onClick={() => {
                            setEditingBudget(budget);
                            setModalOpen(true);
                          }}
                          aria-label={`Edit ${budget.category} budget`}
                        >
                          <Pencil size={15} />
                        </button>
                        <button
                          type="button"
                          className="btn-icon danger"
                          onClick={() => setDeletingBudget(budget)}
                          aria-label={`Delete ${budget.category} budget`}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </div>

                    {isLegacy ? (
                      <>
                        <div className="budget-figures">
                          <span className="budget-spent">
                            {formatRawAmount(budget.originalLimitAmount)}
                          </span>
                          <span className="budget-limit">Currency not set</span>
                        </div>
                        <div className="budget-foot">
                          <span>Edit this budget to assign INR, USD, or EUR.</span>
                        </div>
                      </>
                    ) : isUnsupported || isUnavailable ? (
                      <>
                        <div className="budget-figures">
                          <span className="budget-spent">Unavailable</span>
                          <span className="budget-limit">
                            limit {formatCurrency(budget.originalLimitAmount, budget.currency)}
                          </span>
                        </div>
                        <div className="budget-foot">
                          <span>
                            {isUnsupported
                              ? `Legacy ${budget.currency} budget — edit to update currency.`
                              : 'Exchange rates needed to compare spending accurately.'}
                          </span>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="budget-figures">
                          <span className="budget-spent">
                            {formatCurrency(budget.spent, cardCurrency)}
                          </span>
                          <span className="budget-limit">
                            of {formatCurrency(budget.limitAmount, cardCurrency)}
                          </span>
                        </div>

                        {budget.currency && budget.currency !== cardCurrency && (
                          <div className="budget-orig-note">
                            Original limit: {formatCurrency(budget.originalLimitAmount, budget.currency)}
                          </div>
                        )}
                        {budget.conversionStatus === 'unsupported_display' && (
                          <div className="budget-orig-note">
                            Shown in budget currency ({budget.currency})
                          </div>
                        )}

                        <div className="progress-track">
                          <div
                            className={`progress-fill ${budget.status}`}
                            style={{ width: `${Math.min(budget.percentage, 100)}%` }}
                          />
                        </div>

                        <div className="budget-foot">
                          <span>
                            {budget.remaining >= 0
                              ? `${formatCurrency(budget.remaining, cardCurrency)} remaining`
                              : `${formatCurrency(Math.abs(budget.remaining), cardCurrency)} over limit`}
                          </span>
                          <span>Alert at 80%</span>
                        </div>
                        {budget.legacyExpenseCount > 0 && (
                          <div className="budget-orig-note">
                            Excludes {budget.legacyExpenseCount} legacy expense
                            {budget.legacyExpenseCount === 1 ? '' : 's'} without currency
                          </div>
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}

      <BudgetModal
        isOpen={modalOpen}
        month={month}
        budget={editingBudget}
        onClose={() => setModalOpen(false)}
        onSave={handleSave}
      />

      <ConfirmDialog
        isOpen={Boolean(deletingBudget)}
        title="Delete budget"
        message={`Remove the ${deletingBudget?.category} budget${deletingBudget?.startDate ? ` (${formatBudgetRangeLabel(deletingBudget.startDate, deletingBudget.endDate)})` : ''}? Your transactions will not be deleted.`}
        loading={deleting}
        onConfirm={handleDelete}
        onCancel={() => setDeletingBudget(null)}
      />
    </div>
  );
}
