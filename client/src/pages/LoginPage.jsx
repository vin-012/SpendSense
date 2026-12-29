
import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Wallet, Clock, AlertCircle } from 'lucide-react';
import { signInWithEmailAndPassword } from 'firebase/auth';
import { getFirebaseAuth, getFirebaseErrorMessage } from '../config/firebase';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';

export default function LoginPage() {
  const { completeFirebaseAuth } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errorState, setErrorState] = useState(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function attemptLogin() {
    if (submitting) return;

    setErrorState(null);
    setStatusMessage('');

    if (!email.trim() || !password) {
      setErrorState({
        kind: 'validation',
        title: '',
        message: 'Please enter both your email and password.',
        showRetry: false,
      });
      return;
    }

    setSubmitting(true);

    try {
      setStatusMessage('Signing in with Firebase...');

      const credential = await signInWithEmailAndPassword(
        getFirebaseAuth(),
        email.trim(),
        password
      );

      const currentUser = credential.user;

      if (!currentUser.emailVerified) {
        navigate('/verify-email', {
          replace: true,
          state: { email: currentUser.email },
        });
        return;
      }

      setStatusMessage('Connecting to SpendSense...');

      const idToken = await currentUser.getIdToken(true);

      await completeFirebaseAuth(idToken, {
        name: currentUser.displayName || undefined,
      });

      showToast('Welcome back to SpendSense!');
      navigate('/dashboard', { replace: true });
    } catch (err) {
      setErrorState({
        kind: 'auth',
        title: 'Sign-in failed',
        message: getFirebaseErrorMessage(err),
        showRetry: false,
      });
    } finally {
      setStatusMessage('');
      setSubmitting(false);
    }
  }

  function handleSubmit(e) {
    e.preventDefault();
    attemptLogin();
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
            <div className="brand-sub">
              Personal Finance &amp; Budget Tracker
            </div>
          </div>
        </div>

        <h1 className="auth-title">Sign in</h1>
        <p className="auth-subtitle">
          Track cashflow, monitor budgets, and stay on target.
        </p>

        {submitting && statusMessage && (
          <div className="otp-info-banner" role="status">
            <Clock size={16} />
            <span>{statusMessage}</span>
          </div>
        )}

        {errorState && (
          <div className="error-banner" role="alert">
            <div className="login-banner-body">
              <div className="login-banner-head">
                <AlertCircle size={17} />
                <div className="login-banner-text">
                  {errorState.title && (
                    <div className="login-banner-title">
                      {errorState.title}
                    </div>
                  )}
                  <div>{errorState.message}</div>
                </div>
              </div>
            </div>
          </div>
        )}

        <form className="form-stack" onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label htmlFor="login-email">Email address</label>
            <input
              id="login-email"
              type="email"
              className="input"
              placeholder="you@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
            />
          </div>

          <div className="field">
            <label htmlFor="login-password">Password</label>
            <input
              id="login-password"
              type="password"
              className="input"
              placeholder="Enter your password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
            />
          </div>

          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting}
            style={{ marginTop: 4 }}
          >
            {submitting ? statusMessage || 'Signing in...' : 'Sign in'}
          </button>
        </form>

        <p className="auth-switch">
          New to SpendSense? <Link to="/register">Create an account</Link>
        </p>
      </div>
    </div>
  );
}