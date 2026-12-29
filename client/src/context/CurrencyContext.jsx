import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react';
import { api } from '../api/client';
import { useAuth } from './AuthContext';
import {
  normalizeCurrencyCode,
  isSupportedCurrency,
  isLegacyCurrency,
} from '../constants/currencies';

const EMPTY_RATE_STATE = {
  baseCurrency: 'USD',
  rates: null,
  pairs: null,
  asOfDate: null,
  lastCheckedAt: null,
  source: null,
  isStale: false,
  available: false,
  status: 'idle',
};

const CurrencyContext = createContext(null);

export function CurrencyProvider({ children }) {
  const { user, updateCurrency } = useAuth();
  const [displayCurrency, setDisplayCurrency] = useState(
    () => normalizeCurrencyCode(user?.currency) || 'USD'
  );
  const [rateState, setRateState] = useState(EMPTY_RATE_STATE);
  const [ratesLoading, setRatesLoading] = useState(false);

  const userIdRef = useRef(user?._id || null);
  const rateRequestIdRef = useRef(0);
  const activeControllerRef = useRef(null);
  const currencyChangeSeqRef = useRef(0);

  // Sync displayCurrency whenever the authenticated user changes (login / restore / logout).
  useEffect(() => {
    const nextUserId = user?._id || null;
    if (nextUserId !== userIdRef.current) {
      userIdRef.current = nextUserId;
      currencyChangeSeqRef.current += 1;
      rateRequestIdRef.current += 1;
      if (activeControllerRef.current) {
        activeControllerRef.current.abort();
        activeControllerRef.current = null;
      }
      if (!nextUserId) {
        setDisplayCurrency('USD');
        setRateState(EMPTY_RATE_STATE);
        setRatesLoading(false);
        return;
      }
    }

    if (user?.currency) {
      setDisplayCurrency(normalizeCurrencyCode(user.currency) || 'USD');
    }
  }, [user?._id, user?.currency]);

  const refreshRates = useCallback(async () => {
    if (!userIdRef.current) return;

    if (activeControllerRef.current) {
      activeControllerRef.current.abort();
    }
    const controller = new AbortController();
    activeControllerRef.current = controller;
    const requestId = rateRequestIdRef.current + 1;
    rateRequestIdRef.current = requestId;

    setRatesLoading(true);
    try {
      const res = await api.getExchangeRates({ signal: controller.signal });
      if (controller.signal.aborted || requestId !== rateRequestIdRef.current || !userIdRef.current) {
        return;
      }
      setRateState(res?.data || { ...EMPTY_RATE_STATE, status: 'unavailable', isStale: true });
    } catch (err) {
      if (
        err?.name !== 'AbortError' &&
        !controller.signal.aborted &&
        requestId === rateRequestIdRef.current &&
        userIdRef.current
      ) {
        setRateState((prev) =>
          prev?.available
            ? { ...prev, isStale: true, status: 'stale' }
            : { ...EMPTY_RATE_STATE, status: 'unavailable', isStale: true }
        );
      }
    } finally {
      if (
        !controller.signal.aborted &&
        requestId === rateRequestIdRef.current
      ) {
        setRatesLoading(false);
      }
      if (activeControllerRef.current === controller) {
        activeControllerRef.current = null;
      }
    }
  }, []);

  // Fetch exchange rates once when an authenticated user session becomes active.
  useEffect(() => {
    if (!user?._id) return undefined;
    refreshRates();
    return () => {
      if (activeControllerRef.current) {
        activeControllerRef.current.abort();
        activeControllerRef.current = null;
      }
    };
  }, [user?._id, refreshRates]);

  const changeDisplayCurrency = useCallback(
    async (nextCurrency) => {
      const normalized = normalizeCurrencyCode(nextCurrency);
      if (!isSupportedCurrency(normalized)) {
        throw new Error('Please select a supported currency (INR, USD, or EUR).');
      }

      const previousCurrency = displayCurrency;
      const changeSeq = currencyChangeSeqRef.current + 1;
      currencyChangeSeqRef.current = changeSeq;

      // Update UI immediately so every page recalculates without waiting for network round-trip.
      setDisplayCurrency(normalized);

      try {
        await updateCurrency(normalized);
      } catch (err) {
        // Roll back only if no newer selection was made in the meantime.
        if (currencyChangeSeqRef.current === changeSeq) {
          setDisplayCurrency(previousCurrency);
        }
        throw err;
      }
    },
    [displayCurrency, updateCurrency]
  );

  const hasLegacyCurrency = isLegacyCurrency(displayCurrency);

  return (
    <CurrencyContext.Provider
      value={{
        displayCurrency,
        hasLegacyCurrency,
        rateState,
        ratesLoading,
        refreshRates,
        changeDisplayCurrency,
      }}
    >
      {children}
    </CurrencyContext.Provider>
  );
}

export function useCurrency() {
  const ctx = useContext(CurrencyContext);
  if (!ctx) throw new Error('useCurrency must be used within CurrencyProvider');
  return ctx;
}
