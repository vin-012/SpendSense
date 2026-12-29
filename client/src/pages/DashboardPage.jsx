import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  TrendingUp,
  TrendingDown,
  PiggyBank,
  AlertTriangle,
  Plus,
  ArrowRight,
  Receipt,
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  PieChart,
  Pie,
  Cell,
} from 'recharts';
import { api } from '../api/client';
import { useCurrency } from '../context/CurrencyContext';
import { useToast } from '../context/ToastContext';
import {
  BUDGET_DURATION_LABELS,
  formatBudgetRangeLabel,
  formatCurrency,
  formatCompactCurrency,
  formatDate,
  getCurrentMonth,
} from '../utils/format';
import { computeDashboardViewModel } from '../utils/currencyConversion';
import { getCategoryColor } from '../constants/categories';
import StatCard from '../components/StatCard';
import MonthPicker from '../components/MonthPicker';
import ExchangeRateTicker from '../components/ExchangeRateTicker';
import AmountDisplay from '../components/AmountDisplay';
import ConversionNotice from '../components/ConversionNotice';
import TransactionModal from '../components/TransactionModal';
import { LoadingSpinner, EmptyState, ErrorBanner } from '../components/Feedback';

export default function DashboardPage() {
  const { displayCurrency, hasLegacyCurrency, rateState, ratesLoading, refreshRates } = useCurrency();
  const { showToast } = useToast();

  const [month, setMonth] = useState(getCurrentMonth());
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalOpen, setModalOpen] = useState(false);

  const loadDashboard = useCallback(async (signal) => {
    setLoading(true);
    setError('');
    try {
      const res = await api.getDashboardSummary(month, { signal });
      if (!signal?.aborted) {
        setData(res.data);
      }
    } catch (err) {
      if (err.name !== 'AbortError') {
        setError(err.message || 'Failed to load dashboard summary.');
      }
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, [month]);

  useEffect(() => {
    const controller = new AbortController();
    loadDashboard(controller.signal);
    return () => controller.abort();
  }, [loadDashboard]);

  async function handleAddTransaction(payload) {
    await api.createTransaction(payload);
    showToast('Transaction added successfully.');
    loadDashboard();
  }

  const view = useMemo(
    () => (data ? computeDashboardViewModel(data, displayCurrency, rateState) : null),
    [data, displayCurrency, rateState]
  );

  const summary = view?.summary || {
    totalIncome: 0,
    totalExpenses: 0,
    netSavings: 0,
    savingsRate: 0,
    transactionCount: 0,
    budgetAlertCount: 0,
    conversionUnavailable: false,
  };

  return (
    <div>
      <div className="page-header dashboard-header">
        <div className="dashboard-heading-group">
          <div>
            <h1 className="page-title">Dashboard</h1>
            <p className="page-subtitle">Monthly cashflow, category breakdown, and budget alerts.</p>
          </div>
          <ExchangeRateTicker />
        </div>
        <div className="header-actions">
          <MonthPicker month={month} onChange={setMonth} />
          <button type="button" className="btn btn-primary" onClick={() => setModalOpen(true)}>
            <Plus size={16} />
            Add transaction
          </button>
        </div>
      </div>

      <ErrorBanner message={error} onRetry={loadDashboard} />

      {view && (
        <ConversionNotice
          hasLegacyDisplay={hasLegacyCurrency}
          conversionUnavailable={view.conversionUnavailable}
          usedStaleRates={view.usedStaleRates}
          rateState={rateState}
          ratesLoading={ratesLoading}
          onRetryRates={refreshRates}
          legacyTransactionCount={view.legacySummary.transactionCount}
          legacyBudgetCount={view.legacySummary.budgetCount}
        />
      )}

      {loading && !data ? (
        <div className="card">
          <LoadingSpinner label="Analyzing your monthly finances..." />
        </div>
      ) : (
        <>
          <div className="stats-grid">
            <StatCard
              label="Total Income"
              value={
                summary.totalIncome === null
                  ? 'Unavailable'
                  : formatCurrency(summary.totalIncome, displayCurrency)
              }
              meta={
                summary.totalIncome === null
                  ? 'Exchange rates required'
                  : 'Earnings recorded this month'
              }
              icon={TrendingUp}
              tone="income"
            />
            <StatCard
              label="Total Expenses"
              value={
                summary.totalExpenses === null
                  ? 'Unavailable'
                  : formatCurrency(summary.totalExpenses, displayCurrency)
              }
              meta={`${summary.transactionCount} total transactions`}
              icon={TrendingDown}
              tone="expense"
            />
            <StatCard
              label="Net Savings"
              value={
                summary.netSavings === null
                  ? 'Unavailable'
                  : formatCurrency(summary.netSavings, displayCurrency)
              }
              meta={
                summary.savingsRate === null
                  ? 'Conversion unavailable'
                  : `${summary.savingsRate}% savings rate`
              }
              icon={PiggyBank}
              tone="primary"
            />
            <StatCard
              label="Budget Alerts"
              value={summary.budgetAlertCount}
              meta={
                view?.unavailableBudgetAlertsCount > 0
                  ? `${view.unavailableBudgetAlertsCount} alert(s) unavailable`
                  : summary.budgetAlertCount > 0
                    ? 'Categories at or above 80%'
                    : 'All budgets on track'
              }
              icon={AlertTriangle}
              tone="warning"
            />
          </div>

          <div className="charts-grid">
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">6-Month Cashflow Trend</h2>
                  <p className="card-subtitle">Income compared against expenses ({displayCurrency})</p>
                </div>
              </div>
              {view?.trendUnavailable ? (
                <EmptyState
                  icon={AlertTriangle}
                  title="Chart conversion unavailable"
                  description="Exchange rates are needed to combine multi-currency cashflow without mixing currencies."
                  action={
                    !hasLegacyCurrency && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={refreshRates}
                        disabled={ratesLoading}
                      >
                        Retry rates
                      </button>
                    )
                  }
                />
              ) : (
                <div className="chart-box">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={view?.monthlyTrend || []}
                      margin={{ top: 8, right: 8, left: 4, bottom: 0 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis
                        dataKey="label"
                        tick={{ fill: '#64748b', fontSize: 12 }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <YAxis
                        tick={{ fill: '#64748b', fontSize: 12 }}
                        axisLine={false}
                        tickLine={false}
                        tickFormatter={(val) => formatCompactCurrency(val, displayCurrency)}
                        width={62}
                      />
                      <Tooltip
                        formatter={(val) => formatCurrency(val, displayCurrency)}
                        contentStyle={{
                          borderRadius: 10,
                          border: '1px solid #e2e8f0',
                          boxShadow: '0 8px 24px rgba(15,23,42,0.08)',
                        }}
                      />
                      <Bar dataKey="income" name="Income" fill="#10b981" radius={[5, 5, 0, 0]} />
                      <Bar dataKey="expense" name="Expenses" fill="#f43f5e" radius={[5, 5, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Expense Breakdown</h2>
                  <p className="card-subtitle">Spending share by category ({displayCurrency})</p>
                </div>
              </div>
              {view?.categoryUnavailable ? (
                <EmptyState
                  icon={AlertTriangle}
                  title="Breakdown unavailable"
                  description="Exchange rates are required to convert expenses across currencies."
                />
              ) : view?.categoryBreakdown?.length ? (
                <>
                  <div style={{ width: '100%', height: 180 }}>
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={view.categoryBreakdown}
                          dataKey="amount"
                          nameKey="category"
                          innerRadius={52}
                          outerRadius={80}
                          paddingAngle={2}
                        >
                          {view.categoryBreakdown.map((entry) => (
                            <Cell key={entry.category} fill={getCategoryColor(entry.category)} />
                          ))}
                        </Pie>
                        <Tooltip formatter={(val) => formatCurrency(val, displayCurrency)} />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="legend-list">
                    {view.categoryBreakdown.slice(0, 5).map((item) => (
                      <div className="legend-item" key={item.category}>
                        <div className="legend-left">
                          <span
                            className="dot"
                            style={{ backgroundColor: getCategoryColor(item.category) }}
                          />
                          <span>{item.category}</span>
                        </div>
                        <span style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>
                          {formatCurrency(item.amount, displayCurrency)} ({item.share}%)
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <EmptyState
                  icon={Receipt}
                  title="No expenses yet"
                  description="Add an expense with a currency for this month to see your category breakdown."
                />
              )}
            </div>
          </div>

          <div className="dashboard-bottom-grid">
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Recent Transactions</h2>
                  <p className="card-subtitle">Latest activity for the selected month</p>
                </div>
                <Link to="/transactions" className="btn btn-ghost" style={{ color: 'var(--primary)' }}>
                  View all <ArrowRight size={15} />
                </Link>
              </div>
              {data?.recentTransactions?.length ? (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Transaction</th>
                        <th>Category</th>
                        <th>Date</th>
                        <th style={{ textAlign: 'right' }}>Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.recentTransactions.map((tx) => (
                        <tr key={tx._id}>
                          <td>
                            <div className="tx-title">{tx.title}</div>
                            {tx.paymentMethod && <div className="tx-notes">{tx.paymentMethod}</div>}
                          </td>
                          <td>
                            <span className="badge badge-neutral">
                              <span
                                className="dot"
                                style={{ backgroundColor: getCategoryColor(tx.category) }}
                              />
                              {tx.category}
                            </span>
                          </td>
                          <td style={{ color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                            {formatDate(tx.date)}
                          </td>
                          <td
                            style={{ textAlign: 'right' }}
                            className={`amount-cell ${tx.type === 'income' ? 'amount-income' : 'amount-expense'}`}
                          >
                            <AmountDisplay
                              amount={tx.amount}
                              currency={tx.currency}
                              displayCurrency={displayCurrency}
                              rateState={rateState}
                              prefix={tx.type === 'income' ? '+' : '-'}
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <EmptyState
                  icon={Receipt}
                  title="No transactions this month"
                  description="Record your first income or expense to populate your dashboard."
                  action={
                    <button type="button" className="btn btn-primary" onClick={() => setModalOpen(true)}>
                      <Plus size={15} /> Add transaction
                    </button>
                  }
                />
              )}
            </div>

            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Budget Alerts</h2>
                  <p className="card-subtitle">Active budgets nearing or over their full-period limits</p>
                </div>
                <Link to="/budgets" className="btn btn-ghost" style={{ color: 'var(--primary)' }}>
                  Manage <ArrowRight size={15} />
                </Link>
              </div>
              {view?.budgetAlerts?.length ? (
                <div className="alert-list">
                  {view.budgetAlerts.map((alert) => {
                    const alertCurrency = alert.displayCurrency || displayCurrency;
                    return (
                      <div className="alert-row" key={alert._id}>
                        <div className="alert-row-top">
                          <strong>{alert.category}</strong>
                          <span className={`badge badge-${alert.status}`}>
                            {alert.status === 'exceeded' ? 'Exceeded' : 'Warning'} · {alert.percentage}%
                          </span>
                        </div>
                        {alert.startDate && alert.endDate && (
                          <div className="budget-period-meta" style={{ marginBottom: 6 }}>
                            <span>{formatBudgetRangeLabel(alert.startDate, alert.endDate)}</span>
                            <span className="budget-period-pill">
                              {BUDGET_DURATION_LABELS[alert.durationType] || 'Custom'}
                              {alert.isLegacyMonthly ? ' · Legacy' : ''}
                            </span>
                          </div>
                        )}
                        <div className="progress-track">
                          <div
                            className={`progress-fill ${alert.status}`}
                            style={{ width: `${Math.min(alert.percentage, 100)}%` }}
                          />
                        </div>
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            fontSize: 12,
                            color: 'var(--text-muted)',
                            marginTop: 6,
                          }}
                        >
                          <span>Spent {formatCurrency(alert.spent, alertCurrency)}</span>
                          <span>Limit {formatCurrency(alert.limitAmount, alertCurrency)}</span>
                        </div>
                        {alert.currency && alert.currency !== alertCurrency && (
                          <div className="amount-orig" style={{ textAlign: 'right' }}>
                            orig. limit {formatCurrency(alert.originalLimitAmount, alert.currency)}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <EmptyState
                  icon={AlertTriangle}
                  title={
                    view?.unavailableBudgetAlertsCount > 0
                      ? 'Budget alerts unavailable'
                      : 'No budget alerts'
                  }
                  description={
                    view?.unavailableBudgetAlertsCount > 0
                      ? 'Exchange rates are required to evaluate mixed-currency budgets accurately.'
                      : "You're safely below 80% on all tracked categories for this month."
                  }
                />
              )}
            </div>
          </div>
        </>
      )}

      <TransactionModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        onSave={handleAddTransaction}
      />
    </div>
  );
}
