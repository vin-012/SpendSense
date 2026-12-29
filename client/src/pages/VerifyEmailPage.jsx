import React, { useEffect, useState, useRef } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Wallet, MailCheck, RefreshCw, CheckCircle2 } from 'lucide-react';
import { applyActionCode, sendEmailVerification } from 'firebase/auth';
import { getFirebaseAuth, getFirebaseErrorMessage } from '../config/firebase';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';

const RESEND_COOLDOWN_SECONDS = 60;

export default function VerifyEmailPage() {
  const { completeFirebaseAuth } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();

  const routeState = location.state || {};
  const mode = searchParams.get('mode');
  const oobCode = searchParams.get('oobCode');

  const [email] = useState(routeState.email || '');
  const [status, setStatus] = useState(
    mode === 'verifyEmail' && oobCode ? 'verifying_link' : 'awaiting'
  );
  const [error, setError] = useState('');
  const [infoMessage, setInfoMessage] = useState(
    routeState.sent
      ? 'We sent a verification link to your Gmail inbox. Click the link to activate your account.'
      : ''
  );
  const [checking, setChecking] = useState(false);
  const [resending, setResending] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(routeState.sent ? RESEND_COOLDOWN_SECONDS : 0);

  const linkHandledRef = useRef(false);

  useEffect(() => {
    if (resendCooldown <= 0) return undefined;
    const timer = setInterval(() => {
      setResendCooldown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

  useEffect(() => {
    if (mode !== 'verifyEmail' || !oobCode || linkHandledRef.current) return;
    linkHandledRef.current = true;

    async function handleActionLink() {
      setStatus('verifying_link');
      setError('');
      try {
        const auth = getFirebaseAuth();
        await applyActionCode(auth, oobCode);
        setStatus('verified');
        setInfoMessage('Your email has been verified! Finishing account setup...');

        if (auth.currentUser) {
          await auth.currentUser.reload();
          if (auth.currentUser.emailVerified) {
            const idToken = await auth.currentUser.getIdToken(true);
            await completeFirebaseAuth(idToken, {
              name: auth.currentUser.displayName || routeState.name || undefined,
            });
            showToast('Email verified! Welcome to SpendSense.');
            navigate('/dashboard', { replace: true });
            return;
          }
        }
        setInfoMessage('Your email is verified! Please sign in to continue.');
      } catch (err) {
        setStatus('error');
        setError(getFirebaseErrorMessage(err));
      }
    }

    handleActionLink();
  }, [mode, oobCode, completeFirebaseAuth, navigate, routeState.name, showToast]);

  async function handleCheckVerified() {
    if (checking) return;
    setChecking(true);
    setError('');
    try {
      const auth = getFirebaseAuth();
      const currentUser = auth.currentUser;
      if (!currentUser) {
        setError('Please click the verification link in your email, then sign in.');
        return;
      }
      await currentUser.reload();
      if (!currentUser.emailVerified) {
        setError('Your email is not verified yet. Please click the link sent to your inbox first.');
        return;
      }
      const idToken = await currentUser.getIdToken(true);
      await completeFirebaseAuth(idToken, {
        name: currentUser.displayName || routeState.name || undefined,
      });
      showToast('Email verified! Welcome to SpendSense.');
      navigate('/dashboard', { replace: true });
    } catch (err) {
      setError(getFirebaseErrorMessage(err));
    } finally {
      setChecking(false);
    }
  }

  async function handleResend() {
    if (resending || resendCooldown > 0) return;
    setResending(true);
    setError('');
    try {
      const auth = getFirebaseAuth();
      const currentUser = auth.currentUser;
      if (!currentUser) {
        setError('Session expired. Please register again or sign in to request a new link.');
        return;
      }
      await sendEmailVerification(currentUser, {
        url: `${window.location.origin}/verify-email`,
      });
      setResendCooldown(RESEND_COOLDOWN_SECONDS);
      setInfoMessage('A new verification link has been sent to your Gmail address.');
      showToast('Verification link resent.', 'info');
    } catch (err) {
      setError(getFirebaseErrorMessage(err));
    } finally {
      setResending(false);
    }
  }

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

        <h1 className="auth-title">
          {status === 'verified' ? 'Email verified' : 'Verify your email'}
        </h1>
        <p className="auth-subtitle">
          {status === 'verifying_link'
            ? 'Confirming your verification link with Firebase...'
            : status === 'verified'
              ? 'Your Gmail address has been confirmed.'
              : 'Open the verification link we sent to your inbox to activate your account.'}
        </p>

        {infoMessage && (
          <div className="otp-info-banner" role="status">
            {status === 'verified' ? <CheckCircle2 size={16} /> : <MailCheck size={16} />}
            <span>{infoMessage}</span>
          </div>
        )}

        {error && (
          <div className="error-banner" role="alert">
            {error}
          </div>
        )}

        {email && (
          <div className="otp-email-pill" style={{ marginBottom: 14 }}>
            <span className="otp-email-label">Sent to</span>
            <strong>{email}</strong>
          </div>
        )}

        <div className="form-stack">
          {status !== 'verified' && status !== 'verifying_link' && (
            <>
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleCheckVerified}
                disabled={checking}
              >
                {checking ? 'Checking verification...' : "I've verified my email"}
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
                    ? `Resend link in ${resendCooldown}s`
                    : 'Resend verification email'}
              </button>
            </>
          )}

          {status === 'verified' && (
            <Link to="/login" className="btn btn-primary" style={{ textAlign: 'center' }}>
              Continue to Sign in
            </Link>
          )}
        </div>

        <p className="auth-switch">
          Need to start over? <Link to="/register">Register again</Link> ·{' '}
          <Link to="/login">Sign in</Link>
        </p>
      </div>
    </div>
  );
}
