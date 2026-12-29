export const LOGIN_NETWORK_ERROR_TITLE = 'Just a moment!';
export const LOGIN_NETWORK_ERROR_MESSAGE =
  "We're getting things ready. Please wait a few seconds and try signing in again.";

export const LOGIN_SERVER_ERROR_TITLE = 'Something went wrong';
export const LOGIN_SERVER_ERROR_MESSAGE =
  'We could not complete your sign-in right now. Please try again in a moment.';

/**
 * Classifies login errors into user-friendly, recruiter-safe messages without
 * leaking raw technical strings such as "Failed to fetch" or stack traces.
 *
 * Only genuine connection failures (no HTTP response received) receive the
 * waiting banner. HTTP 4xx/5xx responses—including ambiguous proxy 500/502/503/504
 * responses that cannot be reliably distinguished from application crashes—are
 * handled separately so users are never misled.
 */
export function classifyLoginError(err) {
  if (!err) {
    return {
      kind: 'other',
      title: '',
      message: 'Sign in failed. Please check your credentials.',
      showRetry: false,
    };
  }

  const rawMessage = typeof err.message === 'string' ? err.message : '';
  const hasHttpStatus = typeof err.status === 'number' && err.status >= 400;

  // Never treat HTTP error responses (4xx/5xx) as network connection failures.
  if (!hasHttpStatus) {
    if (err.isTimeoutError) {
      return {
        kind: 'timeout',
        title: 'Server timed out',
        message: 'The server took too long to respond. Please wait a moment and try again.',
        showRetry: true,
      };
    }

    const looksLikeNetworkError =
      Boolean(err.isNetworkError) ||
      err.status === 0 ||
      (err.name === 'TypeError' && /fetch|network/i.test(rawMessage)) ||
      /failed to fetch|networkerror|load failed|network request failed/i.test(rawMessage);

    if (looksLikeNetworkError) {
      return {
        kind: 'network',
        title: LOGIN_NETWORK_ERROR_TITLE,
        message: LOGIN_NETWORK_ERROR_MESSAGE,
        showRetry: true,
      };
    }
  }

  if (err.status === 401) {
    return {
      kind: 'auth',
      title: '',
      message: rawMessage || 'Invalid email or password.',
      showRetry: false,
    };
  }

  if (err.status === 429) {
    return {
      kind: 'rate_limit',
      title: '',
      message: rawMessage || 'Too many sign-in attempts. Please wait a moment and try again.',
      showRetry: false,
    };
  }

  if (typeof err.status === 'number' && err.status >= 500) {
    return {
      kind: 'server',
      title: LOGIN_SERVER_ERROR_TITLE,
      message: LOGIN_SERVER_ERROR_MESSAGE,
      showRetry: true,
    };
  }

  if (err.status === 400) {
    return {
      kind: 'validation',
      title: '',
      message: rawMessage || 'Please enter a valid email address and password.',
      showRetry: false,
    };
  }

  return {
    kind: 'other',
    title: '',
    message: rawMessage || 'Sign in failed. Please check your credentials.',
    showRetry: false,
  };
}
