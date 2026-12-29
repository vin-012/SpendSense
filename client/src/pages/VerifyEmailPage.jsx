import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Wallet, MailCheck, RefreshCw } from 'lucide-react';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';

function formatCountdown(totalSeconds) {
  const safe = Math.max(0, Number(totalSeconds) || 0);
  const mins = String(Math.floor(safe / 60)).padStart(2, '0');
  const secs = String(safe % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

export default function VerifyEmailPage() {
  const { verifyOtp } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();

  const routeState = location.state || {};
  const hasStateEmail = Boolean(routeState.email);

  const [email, setEmail] = useState(routeState.email || '');
  const [otp, setOtp] = useState('');
  const [error, setError] = useState('');
  const [infoMessage, setInfoMessage] = useState(
    hasStateEmail ? 'A 6-digit verification code was sent to your Gmail address.' : ''
  );
  const [verifying, setVerifying] = useState(false);
  const [resending, setResending] = useState(false);
  const [expiresLeft, setExpiresLeft] = useState(
    hasStateEmail ? Number(routeState.expiresInSeconds) || 600 : 0
  );
  const [resendCooldown, setResendCooldown] = useState(
    hasStateEmail ? Number(routeState.resendAfterSeconds) || 60 : 0
  );

  useEffect(() => {
    if (expiresLeft <= 0 && resendCooldown <= 0) return undefined;
    const timer = setInterval(() => {
      setExpiresLeft((prev) => (prev > 0 ? prev - 1 : 0));
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [expiresLeft, resendCooldown]);

  function handleOtpChange(e) {
    const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 6);
    setOtp(digitsOnly);
    if (error) setError('');
  }

  async function handleVerify(e) {
    e.preventDefault();
    if (verifying) return;
    setError('');

    const normalizedEmail = email.trim();
    if (!normalizedEmail) {
      setError('Enter the Gmail address you used to register.');
      return;
    }
    if (!/^\d{6}$/.test(otp)) {
      setError('Enter the 6-digit verification code sent to your Gmail.');
      return;
    }

    setVerifying(true);
    try {
      await verifyOtp({ email: normalizedEmail, otp });
      showToast('Email verified! Welcome to SpendSense.');
      navigate('/dashboard', { replace: true });
    } catch (err) {
      setError(err.message || 'Verification failed. Please check the code and try again.');
    } finally {
      setVerifying(false);
    }
  }

  async function handleResend() {
    if (resending || resendCooldown > 0) return;
    setError('');

    const normalizedEmail = email.trim();
    if (!normalizedEmail) {
      setError('Enter the Gmail address you used to register.');
      return;
    }

    setResending(true);
    try {
      const res = await api.resendOtp({ email: normalizedEmail });
      setExpiresLeft(Number(res?.data?.expiresInSeconds) || 600);
      setResendCooldown(Number(res?.data?.resendAfterSeconds) || 60);
      setOtp('');
      setInfoMessage(res?.message || 'A new verification code has been requested.');
      showToast('Verification code request sent.', 'info');
    } catch (err) {
      const retryAfter = Number(err.errors?.[0]?.retryAfterSeconds);
      if (err.status === 429 && Number.isFinite(retryAfter) && retryAfter > 0) {
        setResendCooldown(retryAfter);
      }
      setError(err.message || 'Could not resend verification code. Please try again later.');
    } finally {
      setResending(false);
    }
  }

  const codeExpired = hasStateEmail && expiresLeft === 0;

  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="auth-brand">
          <div className="brand-icon">
            <Wallet size={18} />
          </div>
          <div>
            <div className="brand-name">SpendSense</div>
            <div className="brand-sub">Personal Finance &amp; Budget Tracker</div>
          </div>
        </div>

        <h1 className="auth-title">Verify your email</h1>
        <p className="auth-subtitle">
          Enter the 6-digit code we sent to finish creating your account.
        </p>

        {infoMessage && (
          <div className="otp-info-banner" role="status">
            <MailCheck size={16} />
            <span>{infoMessage}</span>
          </div>
        )}

        {error && (
          <div className="error-banner" role="alert">
            {error}
          </div>
        )}

        <form className="form-stack" onSubmit={handleVerify} noValidate>
          {hasStateEmail ? (
            <div className="otp-email-pill">
              <span className="otp-email-label">Sent to</span>
              <strong>{email}</strong>
            </div>
          ) : (
            <div className="field">
              <label htmlFor="verify-email">Gmail address</label>
              <input
                id="verify-email"
                type="email"
                className="input"
                placeholder="you@gmail.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
              />
            </div>
          )}

          <div className="field">
            <label htmlFor="verify-otp">Verification code</label>
            <input
              id="verify-otp"
              className="input otp-input"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="000000"
              maxLength={6}
              value={otp}
              onChange={handleOtpChange}
              autoFocus
            />
          </div>

          {hasStateEmail && (
            <div className="otp-meta-row">
              {codeExpired ? (
                <span className="otp-expired">Code expired — please resend a new code.</span>
              ) : (
                <span className="otp-timer">Code expires in {formatCountdown(expiresLeft)}</span>
              )}
            </div>
          )}

          <button
            type="submit"
            className="btn btn-primary"
            disabled={verifying || otp.length !== 6}
          >
            {verifying ? 'Verifying code...' : 'Verify & continue'}
          </button>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleResend}
            disabled={resending || resendCooldown > 0}
          >
            <RefreshCw size={15} />
            {resending
              ? 'Sending...'
              : resendCooldown > 0
                ? `Resend code in ${resendCooldown}s`
                : 'Resend verification code'}
          </button>
        </form>

        <p className="auth-switch">
          Wrong email? <Link to="/register">Register again</Link> ·{' '}
          <Link to="/login">Sign in</Link>
        </p>
      </div>
    </div>
  );
}
