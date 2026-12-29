import React from 'react';
import { formatCurrency, formatRawAmount } from '../utils/format';
import { convertMoney } from '../utils/currencyConversion';

/**
 * Displays a monetary amount in the global display currency while preserving visibility
 * of the original amount & currency whenever they differ or conversion is unavailable.
 */
export default function AmountDisplay({
  amount,
  currency,
  displayCurrency,
  rateState,
  prefix = '',
  className = '',
}) {
  if (!currency) {
    return (
      <div className={className}>
        <div>
          {prefix}
          {formatRawAmount(amount)}
        </div>
        <div className="amount-orig amount-legacy">Currency not set</div>
      </div>
    );
  }

  const result = convertMoney(amount, currency, displayCurrency, rateState);

  if (result.status === 'same_currency') {
    return (
      <div className={className}>
        {prefix}
        {formatCurrency(amount, currency)}
      </div>
    );
  }

  if (result.status === 'converted' || result.status === 'converted_stale') {
    return (
      <div className={className}>
        <div>
          {prefix}
          {formatCurrency(result.value, displayCurrency)}
        </div>
        <div className="amount-orig">
          orig. {formatCurrency(amount, currency)}
        </div>
      </div>
    );
  }

  const fallbackNote =
    result.status === 'unsupported_display'
      ? `Original (${currency})`
      : 'Conversion unavailable';

  return (
    <div className={className}>
      <div>
        {prefix}
        {formatCurrency(amount, currency)}
      </div>
      <div className="amount-orig amount-warn">{fallbackNote}</div>
    </div>
  );
}
