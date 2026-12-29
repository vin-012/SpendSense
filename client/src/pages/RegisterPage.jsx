import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Wallet } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../context/ToastContext';

const GMAIL_PATTERN = /^[^\s@]+@gmail\.com$/i;

export default function RegisterPage() {
  const { register } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const [form, setForm] = useState({
    name: '',
    email: '',
    password: '',
  });
  const [errors, setErrors] = useState({});
  const [apiError, setApiError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  function validate() {
    const next = {};
    const trimmedEmail = form.email.trim();
    if (form.name.trim().length < 2) next.name = 'Name must be at least 2 characters.';
    if (!GMAIL_PATTERN.test(trimmedEmail)) {
      next.email = 'Please enter a valid @gmail.com address.';
    }
    if (form.password.length < 8 || !/\d/.test(form.password)) {
      next.password = 'Use at least 8 characters including a number.';
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  async function handleSubmit(e) {
    e.preventDefault();
    if (submitting) return;
    setApiError('');
    if (!validate()) return;

    setSubmitting(true);
    try {
      const data = await register({
        name: form.name.trim(),
        email: form.email.trim(),
        password: form.password,
      });
      showToast('Verification code sent to your Gmail address.', 'info');
      navigate('/verify-email', {
        state: {
          email: data?.email || form.email.trim().toLowerCase(),
          expiresInSeconds: data?.expiresInSeconds || 600,
          resendAfterSeconds: data?.resendAfterSeconds || 60,
        },
      });
    } catch (err) {
      if (err.errors?.length) {
        const mapped = {};
        err.errors.forEach((item) => {
          if (item.field === 'resend') {
            setApiError(err.message);
          } else {
            mapped[item.field] = item.message;
          }
        });
        setErrors(mapped);
      } else {
        setApiError(err.message || 'Could not start registration. Please try again.');
      }
    } finally {
      setSubmitting(false);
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

        <h1 className="auth-title">Create your account</h1>
        <p className="auth-subtitle">
          Register with a Gmail address to verify your account and start tracking budgets.
        </p>

        {apiError && <div className="error-banner">{apiError}</div>}

        <form className="form-stack" onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label htmlFor="reg-name">Full name</label>
            <input
              id="reg-name"
              className="input"
              placeholder="Alex Morgan"
              value={form.name}
              onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
              autoComplete="name"
            />
            {errors.name && <div className="field-error">{errors.name}</div>}
          </div>

          <div className="field">
            <label htmlFor="reg-email">Gmail address</label>
            <input
              id="reg-email"
              type="email"
              className="input"
              placeholder="you@gmail.com"
              value={form.email}
              onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))}
              autoComplete="email"
            />
            {errors.email && <div className="field-error">{errors.email}</div>}
          </div>

          <div className="field">
            <label htmlFor="reg-password">Password</label>
            <input
              id="reg-password"
              type="password"
              className="input"
              placeholder="Minimum 8 chars, include a number"
              value={form.password}
              onChange={(e) => setForm((p) => ({ ...p, password: e.target.value }))}
              autoComplete="new-password"
            />
            {errors.password && <div className="field-error">{errors.password}</div>}
          </div>

          <button type="submit" className="btn btn-primary" disabled={submitting} style={{ marginTop: 4 }}>
            {submitting ? 'Sending verification code...' : 'Continue with email verification'}
          </button>
        </form>

        <p className="auth-switch">
          Already have an account? <Link to="/login">Sign in</Link>
        </p>
      </div>
    </div>
  );
}
