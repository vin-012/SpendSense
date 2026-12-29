import React, { useEffect, useState, useCallback } from 'react';
import {
  Lightbulb,
  AlertTriangle,
  AlertOctagon,
  Info,
  Sparkles,
} from 'lucide-react';
import { api } from '../api/client';
import { useCurrency } from '../context/CurrencyContext';
import { isSupportedCurrency } from '../constants/currencies';
import { getCurrentMonth } from '../utils/format';
import MonthPicker from '../components/MonthPicker';
import ConversionNotice from '../components/ConversionNotice';
import { LoadingSpinner, EmptyState, ErrorBanner } from '../components/Feedback';

const SEVERITY_META = {
  critical: { icon: AlertOctagon, badge: 'exceeded', label: 'Action needed' },
  warning: { icon: AlertTriangle, badge: 'warning', label: 'Watch' },
  info: { icon: Info, badge: 'neutral', label: 'Summary' },
  tip: { icon: Lightbulb, badge: 'on_track', label: 'Tip' },
};

export default function InsightsPage() {
  const { displayCurrency, hasLegacyCurrency, rateState, ratesLoading, refreshRates } = useCurrency();

  const [month, setMonth] = useState(getCurrentMonth());
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadInsights = useCallback(async (signal) => {
    setLoading(true);
    setError('');
    try {
      const params = { month };
      if (isSupportedCurrency(displayCurrency)) {
        params.displayCurrency = displayCurrency;
      }
      const res = await api.getInsights(params, { signal });
      if (!signal?.aborted) setData(res.data);
    } catch (err) {
      if (err?.name !== 'AbortError') {
        setError(err.message || 'Failed to load financial insights.');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [month, displayCurrency]);

  useEffect(() => {
    const controller = new AbortController();
    loadInsights(controller.signal);
    return () => controller.abort();
  }, [loadInsights]);

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Smart Insights</h1>
          <p className="page-subtitle">
            Rule-based observations computed strictly from your recorded transactions and budgets.
          </p>
        </div>
        <div className="header-actions">
          <MonthPicker month={month} onChange={setMonth} />
        </div>
      </div>

      <ErrorBanner message={error} onRetry={() => loadInsights()} />

      {data && (
        <ConversionNotice
          hasLegacyDisplay={hasLegacyCurrency}
          conversionUnavailable={Boolean(data.conversionUnavailable)}
          usedStaleRates={Boolean(data.usedStaleRates)}
          rateState={rateState}
          ratesLoading={ratesLoading}
          onRetryRates={refreshRates}
          legacyTransactionCount={data.legacySummary?.transactionCount || 0}
          legacyBudgetCount={data.legacySummary?.budgetCount || 0}
          legacyLabel="excluded from insight calculations"
          extraMessage={
            data.insufficientHistory
              ? 'Limited historical data (< 2 prior months with expenses). Unusual-spending alerts are paused until enough history exists.'
              : ''
          }
        />
      )}

      {loading && !data ? (
        <div className="card">
          <LoadingSpinner label="Analyzing spending patterns..." />
        </div>
      ) : data?.insights?.length ? (
        <div className="insights-grid">
          {data.insights.map((item) => {
            const meta = SEVERITY_META[item.severity] || SEVERITY_META.info;
            const Icon = meta.icon;
            return (
              <div className="card insight-card" key={item.id}>
                <div className="insight-card-head">
                  <div className="insight-title-row">
                    <div className={`stat-icon ${item.severity === 'critical' ? 'expense' : item.severity === 'warning' ? 'warning' : item.severity === 'tip' ? 'income' : 'primary'}`}>
                      <Icon size={18} />
                    </div>
                    <div>
                      <h3 style={{ fontSize: 15, fontWeight: 700 }}>{item.title}</h3>
                      <span className={`badge badge-${meta.badge}`} style={{ marginTop: 4 }}>
                        {meta.label}
                      </span>
                    </div>
                  </div>
                  {item.metric && <div className="insight-metric">{item.metric}</div>}
                </div>
                <p style={{ fontSize: 13.5, color: 'var(--text)' }}>{item.message}</p>
                <div className="insight-reason">
                  <strong>Why this appeared:</strong> {item.reason}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="card">
          <EmptyState
            icon={Sparkles}
            title="No insights for this month yet"
            description="Record transactions with a supported currency (INR, USD, or EUR) and create budgets to generate tailored spending alerts and saving tips."
          />
        </div>
      )}
    </div>
  );
}
