import React from 'react';
import { AlertTriangle, Info, RefreshCw } from 'lucide-react';
import { formatDateOnly } from '../utils/format';

/**
 * Consolidates conversion warnings across Dashboard, Transactions, and Budgets:
 * - Legacy GBP display currency notice
 * - Unavailable or stale exchange-rate alerts with manual Retry
 * - Excluded legacy records lacking an assigned currency
 * - Optional extra notice (e.g. amount sort fallback)
 */
export default function ConversionNotice({
  hasLegacyDisplay = false,
  conversionUnavailable = false,
  usedStaleRates = false,
  rateState = null,
  ratesLoading = false,
  onRetryRates = null,
  legacyTransactionCount = 0,
  legacyBudgetCount = 0,
  legacyLabel = 'excluded from converted totals',
  extraMessage = '',
}) {
  const notices = [];

  if (hasLegacyDisplay) {
    notices.push({
      key: 'legacy-display',
      tone: 'warning',
      icon: AlertTriangle,
      text: 'Your saved display currency is legacy GBP. Exchange-rate conversion to GBP is unavailable—select INR, USD, or EUR in the sidebar to view converted totals.',
      canRetry: false,
    });
  } else if (conversionUnavailable) {
    notices.push({
      key: 'unavailable',
      tone: 'warning',
      icon: AlertTriangle,
      text: 'Live exchange rates are currently unavailable. Same-currency values remain visible, while cross-currency totals are shown as Unavailable instead of mixing currencies.',
      canRetry: Boolean(onRetryRates),
    });
  } else if (usedStaleRates && rateState?.available) {
    notices.push({
      key: 'stale',
      tone: 'warning',
      icon: AlertTriangle,
      text: `Showing converted values using stale published reference rates from ${formatDateOnly(rateState.asOfDate)}.`,
      canRetry: Boolean(onRetryRates),
    });
  }

  if (legacyTransactionCount > 0 || legacyBudgetCount > 0) {
    const parts = [];
    if (legacyTransactionCount > 0) {
      parts.push(
        `${legacyTransactionCount} legacy transaction${legacyTransactionCount === 1 ? '' : 's'}`
      );
    }
    if (legacyBudgetCount > 0) {
      parts.push(
        `${legacyBudgetCount} legacy budget${legacyBudgetCount === 1 ? '' : 's'}`
      );
    }
    notices.push({
      key: 'legacy-records',
      tone: 'info',
      icon: Info,
      text: `${parts.join(' and ')} without a saved currency ${legacyTransactionCount + legacyBudgetCount === 1 ? 'is' : 'are'} ${legacyLabel}. Edit ${legacyTransactionCount + legacyBudgetCount === 1 ? 'it' : 'them'} individually to assign the true original currency.`,
      canRetry: false,
    });
  }

  if (extraMessage) {
    notices.push({
      key: 'extra',
      tone: 'info',
      icon: Info,
      text: extraMessage,
      canRetry: false,
    });
  }

  if (notices.length === 0) return null;

  return (
    <div className="conversion-notices">
      {notices.map((notice) => {
        const Icon = notice.icon;
        return (
          <div
            key={notice.key}
            className={`conversion-banner conversion-banner-${notice.tone}`}
            role="status"
          >
            <div className="conversion-banner-content">
              <Icon size={16} aria-hidden="true" />
              <span>{notice.text}</span>
            </div>
            {notice.canRetry && (
              <button
                type="button"
                className="btn btn-secondary conversion-retry-btn"
                onClick={onRetryRates}
                disabled={ratesLoading}
              >
                <RefreshCw size={13} aria-hidden="true" />
                {ratesLoading ? 'Retrying...' : 'Retry'}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
