import React, { useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import {
  LayoutDashboard,
  ArrowLeftRight,
  Target,
  BarChart3,
  Lightbulb,
  Wallet,
  LogOut,
  Menu,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useCurrency } from '../context/CurrencyContext';
import { useToast } from '../context/ToastContext';
import {
  SUPPORTED_CURRENCIES,
  isLegacyCurrency,
  getCurrencySymbol,
} from '../constants/currencies';

const NAV_ITEMS = [
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/transactions', label: 'Transactions', icon: ArrowLeftRight },
  { to: '/budgets', label: 'Budgets', icon: Target },
  { to: '/reports', label: 'Reports', icon: BarChart3 },
  { to: '/insights', label: 'Insights', icon: Lightbulb },
];

export default function Layout() {
  const { user, logout } = useAuth();
  const { displayCurrency, hasLegacyCurrency, changeDisplayCurrency } = useCurrency();
  const { showToast } = useToast();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const initials = (user?.name || 'U')
    .split(' ')
    .map((part) => part[0])
    .join('')
    .toUpperCase()
    .slice(0, 2);

  async function handleCurrencyChange(e) {
    const nextCurrency = e.target.value;
    if (isLegacyCurrency(nextCurrency)) return;
    try {
      await changeDisplayCurrency(nextCurrency);
      showToast(`Display currency switched to ${nextCurrency}`, 'info');
    } catch (err) {
      showToast(err.message || 'Could not update currency', 'error');
    }
  }

  return (
    <div className="app-shell">
      <div
        className={`sidebar-backdrop ${sidebarOpen ? 'open' : ''}`}
        onClick={() => setSidebarOpen(false)}
      />

      <aside className={`sidebar ${sidebarOpen ? 'open' : ''}`}>
        <div className="brand">
          <div className="brand-icon">
            <Wallet size={18} />
          </div>
          <div>
            <div className="brand-name">SpendSense</div>
            <div className="brand-sub">Personal Finance</div>
          </div>
        </div>

        <nav className="nav-list" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}
                onClick={() => setSidebarOpen(false)}
              >
                <Icon size={18} />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <div className="currency-control">
            <span>Currency</span>
            <select
              value={displayCurrency}
              onChange={handleCurrencyChange}
              aria-label="Preferred currency"
            >
              {hasLegacyCurrency && (
                <option value={displayCurrency} disabled>
                  {displayCurrency} ({getCurrencySymbol(displayCurrency)}) — Legacy
                </option>
              )}
              {SUPPORTED_CURRENCIES.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>

          <div className="user-card">
            <div className="user-avatar">{initials}</div>
            <div className="user-meta">
              <div className="user-name">{user?.name}</div>
              <div className="user-email">{user?.email}</div>
            </div>
            <button
              type="button"
              className="btn-icon danger"
              onClick={logout}
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>

      <div className="main-area">
        <header className="mobile-topbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="brand-icon" style={{ width: 30, height: 30 }}>
              <Wallet size={16} />
            </div>
            <span className="brand-name">SpendSense</span>
          </div>
          <button
            type="button"
            className="btn-icon"
            onClick={() => setSidebarOpen((open) => !open)}
            aria-label="Toggle menu"
          >
            {sidebarOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
        </header>

        <main className="page-content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
