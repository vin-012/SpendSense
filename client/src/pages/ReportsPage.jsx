import React, { useEffect, useState, useCallback } from 'react';
import {
  BarChart3,
  Download,
  TrendingUp,
  TrendingDown,
  PiggyBank,
  AlertTriangle,
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { api } from '../api/client';
import { useCurrency } from '../context/CurrencyContext';
import { useToast } from '../context/ToastContext';
import {
  formatCurrency,
  formatCompactCurrency,
  getCurrentMonth,
  getTodayInputDate,
} from '../utils/format';
import { isSupportedCurrency } from '../constants/currencies';
import { getCategoryColor } from '../constants/categories';
import StatCard from '../components/StatCard';
import MonthPicker from '../components/MonthPicker';
import ConversionNotice from '../components/ConversionNotice';
import { LoadingSpinner, EmptyState, ErrorBanner } from '../components/Feedback';

function formatDelta(delta, deltaPct, currency, invertTone = false) {
  if (delta === null || delta === undefined) return 'Comparison unavailable';
  const sign = delta > 0 ? '+' : '';
  const pct = deltaPct !== null && deltaPct !== undefined ? ` (${sign}${deltaPct}%)` : '';
  const label = `${sign}${formatCurrency(delta, currency)}${pct} vs prev period`;
  if (invertTone) return label;
  return label;
}

export default function ReportsPage() {
  const { displayCurrency, hasLegacyCurrency, rateState, ratesLoading, refreshRates } = useCurrency();
  const { showToast } = useToast();

  const nowYear = new Date().getFullYear();
  const nowQuarter = Math.floor(new Date().getMonth() / 3) + 1;

  const [periodType, setPeriodType] = useState('monthly');
  const [month, setMonth] = useState(getCurrentMonth());
  const [year, setYear] = useState(nowYear);
  const [quarter, setQuarter] = useState(nowQuarter);
  const [customStart, setCustomStart] = useState(`${getCurrentMonth()}-01`);
  const [customEnd, setCustomEnd] = useState(getTodayInputDate());

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);

  const buildParams = useCallback(() => {
    const params = { periodType };
    if (isSupportedCurrency(displayCurrency)) {
      params.displayCurrency = displayCurrency;
    }
    if (periodType === 'monthly') {
      params.month = month;
    } else if (periodType === 'quarterly') {
      params.year = year;
      params.quarter = quarter;
    } else if (periodType === 'yearly') {
      params.year = year;
    } else {
      params.startDate = customStart;
      params.endDate = customEnd;
    }
    return params;
  }, [periodType, month, year, quarter, customStart, customEnd, displayCurrency]);

  const loadReport = useCallback(async (signal) => {
    if (periodType === 'custom' && (!customStart || !customEnd || customEnd < customStart)) {
      setError('Select a valid custom date range where end date is on or after start date.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await api.getReport(buildParams(), { signal });
      if (!signal?.aborted) setData(res.data);
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setError(err.message || 'Failed to load financial report.');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [buildParams, periodType, customStart, customEnd]);

  useEffect(() => {
    const controller = new AbortController();
    loadReport(controller.signal);
    return () => controller.abort();
  }, [loadReport]);

  async function handleExportCsv() {
    setExporting(true);
    try {
      const blob = await api.exportReportCsv(buildParams());
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `spendsense-report-${data?.period?.startDate || periodType}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('Report CSV exported successfully.');
    } catch (err) {
      showToast(err.message || 'Could not export report CSV.', 'error');
    } finally {
      setExporting(false);
    }
  }

  const summary = data?.summary;
  const comparison = data?.comparison;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Reports &amp; Analytics</h1>
          <p className="page-subtitle">
            Compare periods, analyze category spending, track savings trends, and export CSV reports.
          </p>
        </div>
        <div className="header-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleExportCsv}
            disabled={exporting || !data}
          >
            <Download size={15} />
            {exporting ? 'Exporting...' : 'Export CSV'}
          </button>
        </div>
      </div>

      <div className="card" style={{ marginBottom: 18 }}>
        <div className="report-controls">
          <div className="scope-toggle" role="group" aria-label="Report period type">
            {[
              { id: 'monthly', label: 'Monthly' },
              { id: 'quarterly', label: 'Quarterly' },
              { id: 'yearly', label: 'Yearly' },
              { id: 'custom', label: 'Custom' },
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={periodType === opt.id ? 'active' : ''}
                onClick={() => setPeriodType(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {periodType === 'monthly' && <MonthPicker month={month} onChange={setMonth} />}

          {periodType === 'quarterly' && (
            <div className="header-actions">
              <select
                className="select"
                style={{ width: 96 }}
                value={quarter}
                onChange={(e) => setQuarter(Number(e.target.value))}
                aria-label="Quarter"
              >
                <option value={1}>Q1</option>
                <option value={2}>Q2</option>
                <option value={3}>Q3</option>
                <option value={4}>Q4</option>
              </select>
              <input
                type="number"
                className="input"
                style={{ width: 100 }}
                min={2000}
                max={2100}
                value={year}
                onChange={(e) => setYear(Number(e.target.value))}
                aria-label="Year"
              />
            </div>
          )}

          {periodType === 'yearly' && (
            <input
              type="number"
              className="input"
              style={{ width: 110 }}
              min={2000}
              max={2100}
              value={year}
              onChange={(e) => setYear(Number(e.target.value))}
              aria-label="Year"
            />
          )}

          {periodType === 'custom' && (
            <div className="header-actions">
              <input
                type="date"
                className="input"
                style={{ width: 158 }}
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                aria-label="Report start date"
              />
              <span style={{ color: 'var(--text-muted)', fontSize: 12.5 }}>to</span>
              <input
                type="date"
                className="input"
                style={{ width: 158 }}
                value={customEnd}
                min={customStart || undefined}
                onChange={(e) => setCustomEnd(e.target.value)}
                aria-label="Report end date"
              />
            </div>
          )}
        </div>
      </div>

      <ErrorBanner message={error} onRetry={() => loadReport()} />

      {data && (
        <ConversionNotice
          hasLegacyDisplay={hasLegacyCurrency}
          conversionUnavailable={Boolean(summary?.conversionUnavailable)}
          usedStaleRates={Boolean(data.usedStaleRates)}
          rateState={rateState}
          ratesLoading={ratesLoading}
          onRetryRates={refreshRates}
          legacyTransactionCount={data.legacySummary?.currentTransactionCount || 0}
          legacyLabel="excluded from report totals"
        />
      )}

      {loading && !data ? (
        <div className="card">
          <LoadingSpinner label="Generating financial report..." />
        </div>
      ) : data ? (
        <>
          <div className="stats-grid">
            <StatCard
              label="Period Income"
              value={
                summary.totalIncome === null
                  ? 'Unavailable'
                  : formatCurrency(summary.totalIncome, displayCurrency)
              }
              meta={formatDelta(comparison?.incomeDelta, comparison?.incomeDeltaPct, displayCurrency)}
              icon={TrendingUp}
              tone="income"
            />
            <StatCard
              label="Period Expenses"
              value={
                summary.totalExpenses === null
                  ? 'Unavailable'
                  : formatCurrency(summary.totalExpenses, displayCurrency)
              }
              meta={formatDelta(
                comparison?.expenseDelta,
                comparison?.expenseDeltaPct,
                displayCurrency,
                true
              )}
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
              label="Transactions Analyzed"
              value={summary.transactionCount}
              meta={`${data.period.startDate} to ${data.period.endDate}`}
              icon={BarChart3}
              tone="warning"
            />
          </div>

          <div className="charts-grid">
            <div className="card">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Income vs Expenses Trend</h2>
                  <p className="card-subtitle">
                    {data.period.label} ({displayCurrency})
                  </p>
                </div>
              </div>
              {data.trendUnavailable ? (
                <EmptyState
                  icon={AlertTriangle}
                  title="Trend conversion unavailable"
                  description="Exchange rates are needed to combine multi-currency records accurately."
                />
              ) : (
                <div className="chart-box">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={data.trend || []} margin={{ top: 8, right: 8, left: 4, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis dataKey="label" tick={{ fill: '#64748b', fontSize: 12 }} axisLine={false} tickLine={false} />
                      <YAxis
                        tick={{ fill: '#64748b', fontSize: 12 }}
                        axisLine={false}
                        tickLine={false}
                        tickFormatter={(val) => formatCompactCurrency(val, displayCurrency)}
                        width={62}
                      />
                      <Tooltip formatter={(val) => formatCurrency(val, displayCurrency)} />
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
                  <h2 className="card-title">Savings Trend</h2>
                  <p className="card-subtitle">Net cashflow per month ({displayCurrency})</p>
                </div>
              </div>
              {data.trendUnavailable ? (
                <EmptyState
                  icon={AlertTriangle}
                  title="Savings trend unavailable"
                  description="Exchange rates are needed to calculate converted savings."
                />
              ) : (
                <div className="chart-box">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={data.trend || []} margin={{ top: 8, right: 12, left: 4, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis dataKey="label" tick={{ fill: '#64748b', fontSize: 12 }} axisLine={false} tickLine={false} />
                      <YAxis
                        tick={{ fill: '#64748b', fontSize: 12 }}
                        axisLine={false}
                        tickLine={false}
                        tickFormatter={(val) => formatCompactCurrency(val, displayCurrency)}
                        width={62}
                      />
                      <Tooltip formatter={(val) => formatCurrency(val, displayCurrency)} />
                      <Line type="monotone" dataKey="savings" name="Net Savings" stroke="#4f46e5" strokeWidth={2.5} dot={{ r: 3 }} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">Category-Wise Expense Analysis</h2>
                <p className="card-subtitle">
                  Compared against {data.previousPeriod.label} ({data.previousPeriod.startDate} to {data.previousPeriod.endDate})
                </p>
              </div>
            </div>
            {data.categoryUnavailable ? (
              <EmptyState
                icon={AlertTriangle}
                title="Category comparison unavailable"
                description="Exchange rates are required to compare multi-currency spending across periods."
              />
            ) : data.categoryBreakdown?.length ? (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Category</th>
                      <th style={{ textAlign: 'right' }}>Current</th>
                      <th style={{ textAlign: 'right' }}>Previous</th>
                      <th style={{ textAlign: 'right' }}>Change</th>
                      <th style={{ textAlign: 'right' }}>Share</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.categoryBreakdown.map((cat) => (
                      <tr key={cat.category}>
                        <td>
                          <span className="badge badge-neutral">
                            <span
                              className="dot"
                              style={{ backgroundColor: getCategoryColor(cat.category) }}
                            />
                            {cat.category}
                          </span>
                        </td>
                        <td style={{ textAlign: 'right' }} className="amount-cell">
                          {formatCurrency(cat.amount, displayCurrency)}
                        </td>
                        <td style={{ textAlign: 'right', color: 'var(--text-secondary)' }}>
                          {formatCurrency(cat.previousAmount, displayCurrency)}
                        </td>
                        <td
                          style={{ textAlign: 'right' }}
                          className={`amount-cell ${cat.changeAmount > 0 ? 'amount-expense' : cat.changeAmount < 0 ? 'amount-income' : ''}`}
                        >
                          {cat.changeAmount > 0 ? '+' : ''}
                          {formatCurrency(cat.changeAmount, displayCurrency)}
                          {cat.changePct !== null ? ` (${cat.changeAmount > 0 ? '+' : ''}${cat.changePct}%)` : ''}
                        </td>
                        <td style={{ textAlign: 'right', color: 'var(--text-secondary)' }}>
                          {cat.share}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <EmptyState
                icon={BarChart3}
                title="No expense data for this period"
                description="Add expenses with INR, USD, or EUR currency to populate category comparisons."
              />
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}
