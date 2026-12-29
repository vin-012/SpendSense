import React, { useEffect, useState, useCallback, useMemo } from 'react';
import {
  Plus,
  Search,
  Download,
  Pencil,
  Trash2,
  Receipt,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { api } from '../api/client';
import { useCurrency } from '../context/CurrencyContext';
import { useToast } from '../context/ToastContext';
import { ALL_CATEGORIES, getCategoryColor } from '../constants/categories';
import { isSupportedCurrency } from '../constants/currencies';
import { formatDate, getCurrentMonth } from '../utils/format';
import MonthPicker from '../components/MonthPicker';
import AmountDisplay from '../components/AmountDisplay';
import ConversionNotice from '../components/ConversionNotice';
import TransactionModal from '../components/TransactionModal';
import ConfirmDialog from '../components/ConfirmDialog';
import { LoadingSpinner, EmptyState, ErrorBanner } from '../components/Feedback';

export default function TransactionsPage() {
  const { displayCurrency, hasLegacyCurrency, rateState, ratesLoading, refreshRates } = useCurrency();
  const { showToast } = useToast();

  const [month, setMonth] = useState(getCurrentMonth());
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [type, setType] = useState('');
  const [category, setCategory] = useState('all');
  const [sortBy, setSortBy] = useState('date');
  const [sortOrder, setSortOrder] = useState('desc');
  const [page, setPage] = useState(1);

  const [items, setItems] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 12, total: 0, totalPages: 1 });
  const [meta, setMeta] = useState({ sortMode: 'default', legacyCount: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingTx, setEditingTx] = useState(null);
  const [deletingTx, setDeletingTx] = useState(null);
  const [deleting, setDeleting] = useState(false);

  // Debounce search input
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Refetch when displayCurrency changes only while sorting by amount (so server-side pagination stays accurate).
  const sortCurrencyParam =
    sortBy === 'amount' && isSupportedCurrency(displayCurrency) ? displayCurrency : '';

  const loadTransactions = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.getTransactions({
        month,
        search,
        type,
        category,
        sortBy,
        sortOrder,
        displayCurrency: sortCurrencyParam || undefined,
        page,
        limit: 12,
      });
      setItems(res.data.items);
      setPagination(res.data.pagination);
      setMeta(res.data.meta || { sortMode: 'default', legacyCount: 0 });
    } catch (err) {
      setError(err.message || 'Failed to load transactions.');
    } finally {
      setLoading(false);
    }
  }, [month, search, type, category, sortBy, sortOrder, sortCurrencyParam, page]);

  useEffect(() => {
    loadTransactions();
  }, [loadTransactions]);

  const conversionSummary = useMemo(() => {
    const hasCrossCurrency = items.some(
      (tx) => tx.currency && isSupportedCurrency(tx.currency) && tx.currency !== displayCurrency
    );
    return {
      unavailable: hasCrossCurrency && !hasLegacyCurrency && !rateState?.available,
      stale: hasCrossCurrency && !hasLegacyCurrency && Boolean(rateState?.available && rateState?.isStale),
    };
  }, [items, displayCurrency, hasLegacyCurrency, rateState]);

  function openAddModal() {
    setEditingTx(null);
    setModalOpen(true);
  }

  function openEditModal(tx) {
    setEditingTx(tx);
    setModalOpen(true);
  }

  async function handleSave(payload) {
    if (editingTx) {
      await api.updateTransaction(editingTx._id, payload);
      showToast('Transaction updated.');
    } else {
      await api.createTransaction(payload);
      showToast('Transaction added.');
    }
    loadTransactions();
  }

  async function handleDelete() {
    if (!deletingTx) return;
    setDeleting(true);
    try {
      await api.deleteTransaction(deletingTx._id);
      showToast('Transaction deleted.');
      setDeletingTx(null);
      if (items.length === 1 && page > 1) {
        setPage((p) => p - 1);
      } else {
        loadTransactions();
      }
    } catch (err) {
      showToast(err.message || 'Could not delete transaction.', 'error');
    } finally {
      setDeleting(false);
    }
  }

  async function handleExportCsv() {
    setExporting(true);
    try {
      const exportParams = { month, search, type, category };
      if (isSupportedCurrency(displayCurrency)) {
        exportParams.displayCurrency = displayCurrency;
      }
      const blob = await api.exportTransactionsCsv(exportParams);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `spendsense-${month}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('CSV exported successfully.');
    } catch (err) {
      showToast(err.message || 'Export failed.', 'error');
    } finally {
      setExporting(false);
    }
  }

  function resetFilters() {
    setSearchInput('');
    setSearch('');
    setType('');
    setCategory('all');
    setSortBy('date');
    setSortOrder('desc');
    setPage(1);
  }

  const sortFallbackMessage =
    sortBy === 'amount' && meta.sortMode === 'raw_fallback'
      ? 'Amount sorting fell back to raw stored values because exchange rates are unavailable across mixed currencies. Legacy records appear last.'
      : '';

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Transactions</h1>
          <p className="page-subtitle">Search, filter, manage, and export your full ledger.</p>
        </div>
        <div className="header-actions">
          <MonthPicker
            month={month}
            onChange={(m) => {
              setMonth(m);
              setPage(1);
            }}
          />
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleExportCsv}
            disabled={exporting || items.length === 0}
          >
            <Download size={15} />
            {exporting ? 'Exporting...' : 'Export CSV'}
          </button>
          <button type="button" className="btn btn-primary" onClick={openAddModal}>
            <Plus size={16} />
            Add transaction
          </button>
        </div>
      </div>

      <ErrorBanner message={error} onRetry={loadTransactions} />

      <ConversionNotice
        hasLegacyDisplay={hasLegacyCurrency}
        conversionUnavailable={conversionSummary.unavailable}
        usedStaleRates={conversionSummary.stale}
        rateState={rateState}
        ratesLoading={ratesLoading}
        onRetryRates={refreshRates}
        legacyTransactionCount={meta.legacyCount || 0}
        legacyLabel="shown without currency conversion"
        extraMessage={sortFallbackMessage}
      />

      <div className="card">
        <div className="filter-bar">
          <div className="search-wrap">
            <Search size={16} className="search-icon" />
            <input
              className="input"
              placeholder="Search title, category, or notes..."
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              aria-label="Search transactions"
            />
          </div>

          <select
            className="select"
            value={type}
            onChange={(e) => {
              setType(e.target.value);
              setPage(1);
            }}
            aria-label="Filter by type"
          >
            <option value="">All types</option>
            <option value="expense">Expenses</option>
            <option value="income">Income</option>
          </select>

          <select
            className="select"
            value={category}
            onChange={(e) => {
              setCategory(e.target.value);
              setPage(1);
            }}
            aria-label="Filter by category"
          >
            <option value="all">All categories</option>
            {ALL_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>

          <select
            className="select"
            value={`${sortBy}:${sortOrder}`}
            onChange={(e) => {
              const [field, order] = e.target.value.split(':');
              setSortBy(field);
              setSortOrder(order);
              setPage(1);
            }}
            aria-label="Sort transactions"
          >
            <option value="date:desc">Newest first</option>
            <option value="date:asc">Oldest first</option>
            <option value="amount:desc">Highest amount</option>
            <option value="amount:asc">Lowest amount</option>
          </select>

          <button type="button" className="btn btn-secondary" onClick={resetFilters}>
            Reset
          </button>
        </div>

        {loading ? (
          <LoadingSpinner label="Loading transactions..." />
        ) : items.length === 0 ? (
          <EmptyState
            icon={Receipt}
            title="No matching transactions"
            description="Try adjusting your filters or add a new transaction for this month."
            action={
              <button type="button" className="btn btn-primary" onClick={openAddModal}>
                <Plus size={15} /> Add transaction
              </button>
            }
          />
        ) : (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Title</th>
                    <th>Category</th>
                    <th>Method</th>
                    <th>Date</th>
                    <th style={{ textAlign: 'right' }}>Amount</th>
                    <th style={{ textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((tx) => (
                    <tr key={tx._id}>
                      <td>
                        <div className="tx-title">{tx.title}</div>
                        {tx.notes && <div className="tx-notes">{tx.notes}</div>}
                      </td>
                      <td>
                        <span className="badge badge-neutral">
                          <span
                            className="dot"
                            style={{ backgroundColor: getCategoryColor(tx.category) }}
                          />
                          {tx.category}
                        </span>
                      </td>
                      <td style={{ color: 'var(--text-secondary)' }}>{tx.paymentMethod || '—'}</td>
                      <td style={{ color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>
                        {formatDate(tx.date)}
                      </td>
                      <td
                        style={{ textAlign: 'right' }}
                        className={`amount-cell ${tx.type === 'income' ? 'amount-income' : 'amount-expense'}`}
                      >
                        <AmountDisplay
                          amount={tx.amount}
                          currency={tx.currency}
                          displayCurrency={displayCurrency}
                          rateState={rateState}
                          prefix={tx.type === 'income' ? '+' : '-'}
                        />
                      </td>
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <button
                          type="button"
                          className="btn-icon"
                          onClick={() => openEditModal(tx)}
                          aria-label={`Edit ${tx.title}`}
                        >
                          <Pencil size={15} />
                        </button>
                        <button
                          type="button"
                          className="btn-icon danger"
                          onClick={() => setDeletingTx(tx)}
                          aria-label={`Delete ${tx.title}`}
                        >
                          <Trash2 size={15} />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="pagination">
              <span>
                Showing {items.length} of {pagination.total} transactions · Page {pagination.page} of{' '}
                {pagination.totalPages}
              </span>
              <div className="pagination-btns">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={pagination.page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft size={15} /> Prev
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={pagination.page >= pagination.totalPages}
                  onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                >
                  Next <ChevronRight size={15} />
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      <TransactionModal
        isOpen={modalOpen}
        transaction={editingTx}
        onClose={() => setModalOpen(false)}
        onSave={handleSave}
      />

      <ConfirmDialog
        isOpen={Boolean(deletingTx)}
        title="Delete transaction"
        message={`Are you sure you want to delete "${deletingTx?.title}"? This action cannot be undone.`}
        loading={deleting}
        onConfirm={handleDelete}
        onCancel={() => setDeletingTx(null)}
      />
    </div>
  );
}
