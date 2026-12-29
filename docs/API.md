# SpendSense REST API Reference

Base URL (local dev): `http://localhost:5000/api`  
Protected routes require: `Authorization: Bearer <JWT_TOKEN>`

---

## Health

### `GET /health`
Checks whether the Express API is running.

**Response (`200 OK`)**
```json
{
  "success": true,
  "service": "spendsense-api",
  "status": "ok",
  "timestamp": "2026-04-12T10:00:00.000Z"
}
```

---

## Authentication

### `POST /auth/register`
Starts Gmail OTP registration. Does **not** create a `User` document or return a JWT until OTP verification succeeds.

**Body**
```json
{
  "name": "Alex Morgan",
  "email": "alex.morgan@gmail.com",
  "password": "Password123",
  "currency": "USD"
}
```
- `email` must be a valid `@gmail.com` address (dots and `+` aliases are canonicalized for duplicate detection).
- `currency` (optional) must be one of `INR`, `USD`, or `EUR`. Legacy `GBP` is rejected for new registrations.
- **202 Accepted**: `{ success: true, message, data: { email, expiresInSeconds, resendAfterSeconds } }`
- **400 Bad Request**: Validation errors array (including non-Gmail or unsupported currency)
- **403 Forbidden**: Reserved demo email address
- **409 Conflict**: Account already exists (including Gmail dot/plus alias)
- **429 Too Many Requests**: Resend cooldown or rate limit active

### `POST /auth/verify-otp`
Verifies the 6-digit OTP sent to the pending user's Gmail address, creates the account, and returns a signed JWT.

**Body**
```json
{
  "email": "alex.morgan@gmail.com",
  "otp": "123456"
}
```
- **201 Created**: `{ success: true, data: { token, user } }`
- **400 Bad Request**: Invalid or expired verification code
- **409 Conflict**: Account already exists
- **429 Too Many Requests**: Maximum verification attempts exceeded or rate limit active

### `POST /auth/resend-otp`
Requests a new verification code for a pending Gmail registration. Returns a generic message when no pending record exists to prevent email enumeration.

**Body**
```json
{
  "email": "alex.morgan@gmail.com"
}
```
- **200 OK**: `{ success: true, message, data: { expiresInSeconds, resendAfterSeconds } }`
- **429 Too Many Requests**: Resend cooldown or rate limit active
- **502 Bad Gateway**: Email delivery provider error (previous valid OTP is preserved)

### `POST /auth/login`
Authenticates an existing user.

**Body**
```json
{
  "email": "user@example.com",
  "password": "YourPassword1"
}
```
- **200 OK**: `{ success: true, data: { token, user } }`
- **401 Unauthorized**: Invalid email or password

### `GET /auth/me` *(Protected)*
Returns the authenticated user profile (password excluded).

### `PATCH /auth/me` *(Protected)*
Updates `name` and/or `currency` (`INR`, `USD`, or `EUR`).
- New `GBP` selections are rejected with `400 Bad Request`.
- Existing legacy accounts with saved currency `GBP` remain readable and can still update `name` without modifying `currency`, or switch to `INR`, `USD`, or `EUR`.
- Demo account `name` updates are rejected with `403 Forbidden`.

---

## Transactions *(All Protected)*

### `GET /transactions`
Lists transactions belonging to the authenticated user with filtering, sorting, and pagination. Each item includes its original stored `currency` (`"INR"`, `"USD"`, `"EUR"`, legacy `"GBP"`, or `null` for legacy unassigned records).

**Query Params**
| Param | Example | Notes |
| --- | --- | --- |
| `month` | `2026-04` | Filters UTC month (`YYYY-MM`) |
| `startDate` / `endDate` | `2026-04-01` | ISO date range (used if `month` omitted) |
| `type` | `expense` | `income` or `expense` |
| `category` | `Food` | Category name or `all` |
| `search` | `grocery` | Case-insensitive regex-safe search across title, notes, category |
| `sortBy` | `date` | `date`, `amount`, `title`, `createdAt` |
| `sortOrder` | `desc` | `asc` or `desc` |
| `displayCurrency` | `USD` | Optional (`INR`, `USD`, `EUR`); enables converted amount sorting |
| `page` | `1` | Positive integer (default `1`) |
| `limit` | `12` | `1`–`100` (default `15`) |

When `sortBy=amount` across mixed currencies and valid exchange rates exist, sorting uses full-precision converted amounts with legacy/unassigned records placed predictably at the end. When rates are unavailable across mixed currencies, `meta.sortMode` is `"raw_fallback"` (legacy records still last).

**Response (`200 OK`)**
```json
{
  "success": true,
  "data": {
    "items": [],
    "pagination": { "page": 1, "limit": 12, "total": 14, "totalPages": 2 },
    "meta": {
      "displayCurrency": "USD",
      "sortMode": "converted",
      "ratesStatus": "available",
      "asOfDate": "2026-12-26",
      "isStale": false,
      "legacyCount": 0
    }
  }
}
```

### `GET /transactions/export`
Accepts the same filter params as `GET /transactions` and streams a CSV download (`text/csv`). Formula prefixes (`=`, `+`, `-`, `@`) are neutralized to prevent CSV injection.

- Always preserves original columns and adds `Currency` (`Unspecified` for legacy unassigned records).
- When `displayCurrency` (`INR`, `USD`, or `EUR`) is provided, appends `Display Currency`, `Converted Amount`, `Rate Date`, and `Conversion Status` (`same_currency`, `converted`, `converted_stale`, `legacy_unspecified`, `unsupported_currency`, or `unavailable`). Converted amounts are left blank—never fabricated—when unavailable or legacy.

### `GET /transactions/:id`
Returns a single transaction owned by the user (`400` on invalid ObjectId, `404` if missing or owned by another user).

### `POST /transactions`
Creates a transaction. `currency` is **required** and restricted to `INR`, `USD`, or `EUR` (`400` if missing or unsupported, including `GBP`).
```json
{
  "title": "Weekly Groceries",
  "amount": 120.5,
  "currency": "USD",
  "type": "expense",
  "category": "Food",
  "date": "2026-04-10",
  "paymentMethod": "Card",
  "notes": "Fresh produce"
}
```

### `PUT /transactions/:id`
Partially or fully updates a transaction owned by the user. Omitting `currency` preserves the stored value (including `null` on legacy records). Supplying `currency` (`INR`, `USD`, or `EUR`) updates or assigns the original currency without converting `amount`.

### `DELETE /transactions/:id`
Deletes a transaction owned by the user.

---

## Budgets *(All Protected)*

Flexible budgets support **exactly 7 approved duration types**: `1_day`, `1_week`, `10_days`, `1_month`, `2_months`, `1_year`, and `custom` (`11_days` is explicitly rejected with `400 Bad Request`). All date ranges are inclusive `YYYY-MM-DD` calendar spans with month-end clamping for `1_month`, `2_months`, and `1_year`.

- Multiple and overlapping budgets for the same category are allowed.
- Exact duplicates (`user` + `category` + `startDate` + `endDate`, including against in-memory resolved legacy monthly budgets) are rejected with `409 Conflict`.
- Existing legacy monthly records containing only `month` are resolved in memory to `startDate = YYYY-MM-01`, `endDate = YYYY-MM-<lastDay>`, `durationType = "1_month"`, and `isLegacyMonthly = true`.

### `GET /budgets?month=YYYY-MM&scope=month|all&displayCurrency=USD`
Lists budgets with original `currency` (`null` for legacy records), resolved date range (`startDate`, `endDate`, `durationType`, `durationDays`, `isLegacyMonthly`), and spending buckets computed across each budget's **own complete inclusive date range**.

- `scope=month` (default): returns budgets whose inclusive `[startDate, endDate]` overlaps the selected `month`.
- `scope=all`: returns all budgets belonging to the user.

Each item includes:
- `currency`, `limitAmount`, `startDate`, `endDate`, `durationType`, `durationDays`, `isLegacyMonthly`, `spentByCurrency` (`[{ currency, amount, count }]`)
- `spent`, `remaining`, `percentage`, `status` (computed in the budget's currency using full-precision conversion, or `null` / explicit status when `legacy_budget`, `unsupported_currency`, or `unavailable`)
- `conversionStatus`, `legacyExpenseCount`, `unsupportedExpenseCount`

Top-level response also includes `month`, `scope`, `categorySpendingByCurrency`, `summary` (including `legacyBudgetCount`, `legacyExpenseCount`, `conversionUnavailable`), and `conversionMeta`.

### `POST /budgets`
Creates a flexible budget.
```json
{
  "category": "Food",
  "durationType": "10_days",
  "startDate": "2026-12-25",
  "limitAmount": 300,
  "currency": "USD"
}
```
- For `durationType: "custom"`, `endDate` (`YYYY-MM-DD`, `>= startDate`) is required.
- **201 Created**: `{ success: true, data: { budget } }`
- **400 Bad Request**: Invalid category, duration (including `11_days`), date, currency, or limit.
- **409 Conflict**: Exact duplicate `(user, category, startDate, endDate)`.

### `PUT /budgets/:id`
Updates an existing budget (flexible or legacy monthly) owned by the authenticated user. Accepts the same payload as `POST /budgets`.
- **200 OK**: `{ success: true, data: { budget } }`
- **404 Not Found**: Budget missing or owned by another user.
- **409 Conflict**: Exact duplicate `(user, category, startDate, endDate)` with another budget.

### `PUT /budgets` *(Backward-Compatible Monthly Upsert)*
Creates or updates (upserts) a monthly budget for `{ category, month, limitAmount, currency }`. `currency` is **required** (`INR`, `USD`, or `EUR`).

### `DELETE /budgets/:id`
Deletes a budget rule (leaves transactions intact).

> **Required Manual MongoDB Index Migration (Run Separately):**  
> Existing databases created before Stage F3 still contain the legacy unique index `user_1_category_1_month_1` (`{ user: 1, category: 1, month: 1 }, { unique: true }`). Application code intentionally does **not** drop existing indexes automatically. Before enabling multiple/overlapping flexible budgets in an existing environment, run manually in `mongosh`:
> ```js
> db.budgets.getIndexes();
> db.budgets.dropIndex("user_1_category_1_month_1");
> db.budgets.createIndex(
>   { user: 1, category: 1, startDate: 1, endDate: 1 },
>   {
>     unique: true,
>     partialFilterExpression: {
>       startDate: { $type: "string" },
>       endDate: { $type: "string" }
>     }
>   }
> );
> ```

---

## Dashboard *(Protected)*

### `GET /dashboard/summary?month=YYYY-MM&displayCurrency=USD`
Runs parallel MongoDB aggregations grouped by currency (preserving `null` for legacy records) and returns:
- Raw buckets for instant frontend recalculation: `totalsByCurrency`, `categoryByCurrency`, `trendByCurrency`, `trendMonths`, `budgetsRaw`, `legacySummary`, `conversionMeta`
- Server-converted backward-compatible views: `summary` (`totalIncome`, `totalExpenses`, `netSavings`, `savingsRate`, `transactionCount`, `budgetAlertCount`, `conversionUnavailable`), `categoryBreakdown`, `monthlyTrend`, `budgetAlerts`
- `recentTransactions`: 6 latest entries for the selected month (each with original `currency`, or `null` if legacy)

Mixed-currency totals are never summed raw; when rates are unavailable for cross-currency data, affected totals are `null` and `conversionUnavailable` is `true`. Legacy records without `currency` are excluded from converted aggregates and counted in `legacySummary`.

---

## Exchange Rates *(Protected)*

### `GET /exchange-rates`
Returns cached daily reference exchange rates keyed to `USD` for the supported currency pairs (`USD/INR` and `EUR/INR`), backed by MongoDB and in-memory caching.

- **Authentication**: Requires `Authorization: Bearer <JWT_TOKEN>` (`401` if missing or invalid).
- **Supported currencies / pairs**: Base `USD` with rates for `USD`, `INR`, and `EUR`; derived `pairs.usdToInr` and `pairs.eurToInr`.
- **Providers & validation**: Uses Frankfurter as primary (`base === "USD"`, strict `YYYY-MM-DD` `date`) and open.er-api as fallback (`result === "success"`, `base_code === "USD"`, valid `time_last_update_utc`). Non-numeric, non-positive, missing, or malformed responses are rejected.
- **Caching & backoff**: Checks providers at most once every 6 hours, deduplicates concurrent in-flight refreshes, and applies a 3-minute in-memory backoff after upstream failures.
- **Dates & timestamps**:
  - `asOfDate`: The actual reference-rate date (`YYYY-MM-DD`) published by the provider (never invented).
  - `lastCheckedAt`: ISO-8601 timestamp of the last **successful** provider retrieval (never updated on failed checks).
- **Stale-rate behavior**: When a refresh fails and a previous valid cached rate exists (or a cached rate exceeds the 36-hour stale threshold), returns `available: true`, `isStale: true`, `status: "stale"`, with the preserved `asOfDate` and `lastCheckedAt`.
- **Unavailable-rate behavior**: When no valid cached rate exists and providers fail, returns `200 OK` with `available: false`, `isStale: true`, `status: "unavailable"`, and `null` for `rates`, `pairs`, `asOfDate`, `lastCheckedAt`, and `source`. Fabricated fallback rates are never returned.

**Available Response (`200 OK`)**
```json
{
  "success": true,
  "data": {
    "baseCurrency": "USD",
    "rates": { "USD": 1, "INR": 84.75, "EUR": 0.92 },
    "pairs": { "usdToInr": 84.75, "eurToInr": 92.1195652173913 },
    "asOfDate": "2026-12-26",
    "lastCheckedAt": "2026-12-29T09:30:00.000Z",
    "source": "frankfurter",
    "isStale": false,
    "available": true,
    "status": "available"
  }
}
```

**Unavailable Response (`200 OK`)**
```json
{
  "success": true,
  "data": {
    "baseCurrency": "USD",
    "rates": null,
    "pairs": null,
    "asOfDate": null,
    "lastCheckedAt": null,
    "source": null,
    "isStale": true,
    "available": false,
    "status": "unavailable"
  }
}
```

---

## Reports & Analytics *(Stage F5, Protected)*

### `GET /reports`
Returns period totals, previous-period comparison, category-wise expense analysis, top categories, and monthly cashflow/savings trend.

**Query Params**
- `periodType`: `monthly` (default), `quarterly`, `yearly`, or `custom`
- `month`: `YYYY-MM` (for `monthly`)
- `year` / `quarter`: integer year (2000–2100) and quarter `1`–`4` (for `quarterly` / `yearly`)
- `startDate` / `endDate`: `YYYY-MM-DD` (for `custom`, max 5-year span)
- `displayCurrency`: optional `INR`, `USD`, or `EUR`

### `GET /reports/export`
Accepts the same query params as `GET /reports` and returns a formula-injection-safe CSV download containing Summary, Category Breakdown, and Trend sections with `Display Currency`, `Rate Date`, and `Conversion Status`.

---

## Smart Financial Insights *(Stage F6, Protected)*

### `GET /insights?month=YYYY-MM&displayCurrency=USD`
Generates deterministic, rule-based financial insights from actual user data (no external AI APIs):
- `summary`: monthly surplus/deficit and savings rate
- `budget_exceeded` / `budget_warning` / `overspend_projection`: evaluated across each overlapping budget's complete inclusive date range
- `increasing_category`: categories rising >= 20% vs previous month
- `unusual_spending`: categories >= 1.5x trailing average (only when >= 2 prior months exist; otherwise `insufficientHistory: true`)
- `saving_suggestion`: 10% reduction estimate on the largest expense category

All multi-currency totals follow F1/F2 rules and exclude unresolved legacy (`null` / `GBP`) records.

---

## Error Format

All errors return a consistent JSON structure:
```json
{
  "success": false,
  "message": "Validation failed",
  "errors": [{ "field": "amount", "message": "Amount must be a number greater than 0" }]
}
```
