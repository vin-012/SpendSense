import React, { useEffect, useState } from 'react';
import { ExternalLink, AlertTriangle, RefreshCw } from 'lucide-react';
import { useCurrency } from '../context/CurrencyContext';
import { formatDateOnly, formatDateTimeLocal } from '../utils/format';

const PAIRS = [
  {
    key: 'usdToInr',
    label: '1 USD',
    pairName: 'USD/INR',
    href: 'https://www.google.com/finance/quote/USD-INR',
  },
  {
    key: 'eurToInr',
    label: '1 EUR',
    pairName: 'EUR/INR',
    href: 'https://www.google.com/finance/quote/EUR-INR',
  },
];

function formatRate(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return value.toFixed(2);
}

/**
 * Compact exchange-rate widget alternating display between USD/INR and EUR/INR every second.
 * Consumes shared CurrencyContext rate state (zero duplicate fetches).
 * NOTE: Only the displayed pair rotates every second; daily reference rates are NEVER polled per second.
 */
export default function ExchangeRateTicker() {
  const { rateState, ratesLoading, refreshRates } = useCurrency();
  const [activeIndex, setActiveIndex] = useState(0);

  // Visual-only rotation every 1 second; NEVER triggers network requests.
  useEffect(() => {
    if (!rateState?.available) return undefined;
    const timer = setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % PAIRS.length);
    }, 1000);
    return () => clearInterval(timer);
  }, [rateState?.available]);

  const activePair = PAIRS[activeIndex];
  const rawRate = rateState?.pairs?.[activePair.key];
  const displayRate = formatRate(rawRate);
  const isAvailable = Boolean(rateState?.available && displayRate);
  const isStale = Boolean(rateState?.isStale);
  const isInitialLoading = ratesLoading && rateState?.status === 'idle';

  function handleRetry() {
    if (ratesLoading) return;
    refreshRates();
  }

  return (
    <div className="fx-widget" role="region" aria-label="Daily exchange rate reference">
      {isInitialLoading ? (
        <div className="fx-box fx-box-muted" role="status">
          <span className="fx-rate-text">Loading rates...</span>
        </div>
      ) : isAvailable ? (
        <div className="fx-row">
          <a
            className={`fx-box ${isStale ? 'fx-box-stale' : ''}`}
            href={activePair.href}
            target="_blank"
            rel="noopener noreferrer"
            title={`View ${activePair.pairName} on Google Finance`}
            aria-label={`View ${activePair.label} equals ${displayRate} INR (${activePair.pairName}) on Google Finance`}
          >
            <span className="fx-rate-text" aria-live="off">
              {activePair.label} = ₹{displayRate}
            </span>
            <span className="fx-box-icons">
              {isStale && (
                <span className="fx-stale-badge">
                  <AlertTriangle size={12} aria-hidden="true" /> Stale
                </span>
              )}
              <ExternalLink size={13} aria-hidden="true" />
            </span>
          </a>
          {isStale && (
            <button
              type="button"
              className="btn-icon fx-retry-btn"
              onClick={handleRetry}
              disabled={ratesLoading}
              aria-label="Retry loading latest exchange rates"
              title="Retry"
            >
              <RefreshCw size={13} aria-hidden="true" />
            </button>
          )}
        </div>
      ) : (
        <div className="fx-box fx-box-muted" role="status">
          <span className="fx-rate-text">Rates unavailable</span>
          <button
            type="button"
            className="btn-icon"
            onClick={handleRetry}
            disabled={ratesLoading}
            aria-label="Retry loading exchange rates"
            title="Retry"
          >
            <RefreshCw size={13} aria-hidden="true" />
          </button>
        </div>
      )}

      <div className="fx-timestamps">
        {isAvailable ? (
          <>
            <div>Rate published for: {formatDateOnly(rateState.asOfDate)}</div>
            <div>Last checked: {formatDateTimeLocal(rateState.lastCheckedAt)}</div>
          </>
        ) : (
          <div>Daily reference rates temporarily unavailable</div>
        )}
      </div>
    </div>
  );
}
