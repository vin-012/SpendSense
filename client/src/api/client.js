function normalizeApiBase(rawUrl) {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '/api';
  if (/^https?:\/\//i.test(trimmed) && !/\/api$/i.test(trimmed)) {
    return `${trimmed}/api`;
  }
  return trimmed;
}

const API_BASE = normalizeApiBase(import.meta.env.VITE_API_URL);
const DEFAULT_TIMEOUT_MS = 15000;

const TOKEN_KEY = 'spendsense_token';

export function getStoredToken() {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token) {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

class ApiError extends Error {
  constructor(message, status, errors = null, meta = {}) {
    super(message);
    this.status = status;
    this.errors = errors;
    this.isNetworkError = Boolean(meta.isNetworkError);
    this.isTimeoutError = Boolean(meta.isTimeoutError);
    this.hasJsonBody = Boolean(meta.hasJsonBody);
  }
}

let onUnauthorized = null;

export function registerUnauthorizedHandler(handler) {
  onUnauthorized = handler;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController();
  const externalSignal = options.signal;
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err?.name === 'AbortError' && timedOut) {
      throw new ApiError(
        'The server took too long to respond. Please try again in a moment.',
        0,
        null,
        { isNetworkError: true, isTimeoutError: true }
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function request(path, options = {}) {
  const token = getStoredToken();
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
  const headers = {
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...options.headers,
  };

  let response;
  try {
    response = await fetchWithTimeout(
      `${API_BASE}${path}`,
      {
        ...options,
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
      },
      timeoutMs
    );
  } catch (err) {
    if (err instanceof ApiError) {
      throw err;
    }
    if (err?.name === 'AbortError') {
      throw err;
    }
    throw new ApiError(
      'Unable to reach the server right now. Please check your connection and try again.',
      0,
      null,
      { isNetworkError: true }
    );
  }

  if (options.responseType === 'blob') {
    if (!response.ok) {
      throw new ApiError('Failed to download file.', response.status);
    }
    return response.blob();
  }

  let payload = null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    payload = await response.json();
  }

  if (!response.ok) {
    if (response.status === 401 && onUnauthorized && !path.startsWith('/auth/login')) {
      onUnauthorized();
    }
    const fallbackMessage =
      response.status >= 500
        ? 'Something went wrong on our side. Please try again in a moment.'
        : `Request failed with status ${response.status}`;
    throw new ApiError(
      response.status >= 500 && !payload?.message ? fallbackMessage : payload?.message || fallbackMessage,
      response.status,
      payload?.errors || null,
      { hasJsonBody: Boolean(payload && typeof payload === 'object') }
    );
  }

  return payload;
}

/**
 * Bounded health-check probe to wake sleeping backends before submitting login POST requests.
 * Never retries login mutations automatically.
 */
export async function waitForServerReady({
  onStatus,
  maxAttempts = 3,
  attemptTimeoutMs = 7000,
  delayMs = 1500,
} = {}) {
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (typeof onStatus === 'function') {
      onStatus(
        attempt === 1
          ? 'Connecting to SpendSense server...'
          : 'Waking up the server. This may take a moment.'
      );
    }

    try {
      const response = await fetchWithTimeout(
        `${API_BASE}/health`,
        { method: 'GET', headers: { Accept: 'application/json' } },
        attemptTimeoutMs
      );

      if (response.ok) {
        return { ready: true, attempts: attempt };
      }

      lastError = new ApiError(
        response.status >= 500
          ? 'The SpendSense server is currently unavailable. Please try again shortly.'
          : `Server health check failed with status ${response.status}.`,
        response.status
      );

      // Do not retry non-transient 4xx responses.
      if (response.status < 500) {
        break;
      }
    } catch (err) {
      lastError =
        err instanceof ApiError
          ? err
          : new ApiError(
              'Unable to reach the SpendSense server. Please check your connection and try again.',
              0,
              null,
              { isNetworkError: true }
            );
    }

    if (attempt < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw lastError || new ApiError('Unable to reach the SpendSense server.', 0, null, { isNetworkError: true });
}

export const api = {
  // Health
  getHealth: (options = {}) => request('/health', options),

  // Auth
  register: (data) => request('/auth/register', { method: 'POST', body: data }),
  verifyOtp: (data) => request('/auth/verify-otp', { method: 'POST', body: data }),
  resendOtp: (data) => request('/auth/resend-otp', { method: 'POST', body: data }),
  firebaseSession: (data) => request('/auth/firebase-session', { method: 'POST', body: data }),
  login: (data) => request('/auth/login', { method: 'POST', body: data }),
  getMe: () => request('/auth/me'),
  updateProfile: (data) => request('/auth/me', { method: 'PATCH', body: data }),

  // Dashboard
  getDashboardSummary: (month, options = {}) => {
    const { displayCurrency, ...fetchOptions } = options;
    const query = new URLSearchParams({ month });
    if (displayCurrency) query.set('displayCurrency', displayCurrency);
    return request(`/dashboard/summary?${query.toString()}`, fetchOptions);
  },

  // Reports & Analytics (Stage F5)
  getReport: (params = {}, options = {}) => {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') {
        query.set(key, String(value));
      }
    });
    return request(`/reports?${query.toString()}`, options);
  },
  exportReportCsv: (params = {}) => {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') {
        query.set(key, String(value));
      }
    });
    return request(`/reports/export?${query.toString()}`, { responseType: 'blob' });
  },

  // Smart Financial Insights (Stage F6)
  getInsights: (params = {}, options = {}) => {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') {
        query.set(key, String(value));
      }
    });
    return request(`/insights?${query.toString()}`, options);
  },

  // Exchange Rates
  getExchangeRates: (options = {}) => request('/exchange-rates', options),

  // Transactions
  getTransactions: (params = {}) => {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') {
        query.set(key, String(value));
      }
    });
    return request(`/transactions?${query.toString()}`);
  },
  createTransaction: (data) => request('/transactions', { method: 'POST', body: data }),
  updateTransaction: (id, data) =>
    request(`/transactions/${id}`, { method: 'PUT', body: data }),
  deleteTransaction: (id) => request(`/transactions/${id}`, { method: 'DELETE' }),
  exportTransactionsCsv: (params = {}) => {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') {
        query.set(key, String(value));
      }
    });
    return request(`/transactions/export?${query.toString()}`, { responseType: 'blob' });
  },

  // Budgets
  getBudgets: (month, options = {}) => {
    const query = new URLSearchParams();
    if (month) query.set('month', month);
    if (options.scope) query.set('scope', options.scope);
    if (options.displayCurrency) query.set('displayCurrency', options.displayCurrency);
    return request(`/budgets?${query.toString()}`);
  },
  createBudget: (data) => request('/budgets', { method: 'POST', body: data }),
  updateBudget: (id, data) => request(`/budgets/${id}`, { method: 'PUT', body: data }),
  upsertBudget: (data) => request('/budgets', { method: 'PUT', body: data }),
  deleteBudget: (id) => request(`/budgets/${id}`, { method: 'DELETE' }),
};

export { ApiError, API_BASE };
