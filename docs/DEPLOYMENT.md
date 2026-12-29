# SpendSense Deployment, Index Migration & Troubleshooting Guide

## Live Render URLs
- **Frontend (Static Site):** https://spendsense-frontend-wdck.onrender.com
- **Backend (Web Service):** https://spendsense-98l5.onrender.com
- **Health Check:** https://spendsense-98l5.onrender.com/api/health

## Confirmed Root Cause of Production Login "Failed to fetch"
Live HTTP probe on `2026-12-29T11:04:59Z`:
- `https://spendsense-frontend-wdck.onrender.com` returned `HTTP/1.1 200 OK`.
- `https://spendsense-98l5.onrender.com/api/health` returned **`HTTP/1.1 502 Bad Gateway`** with header **`x-render-routing: no-deploy`**.
- Because Render's 502 error HTML lacks CORS headers, browsers block the response and report `TypeError: Failed to fetch` on the login page.

### Action Required on Render Dashboard (Backend Service)
1. Open the Render dashboard for **`spendsense-backend`** (`spendsense-98l5.onrender.com`).
2. Check **Events / Deploys / Logs** to confirm why there is no active deploy (failed build or suspended service).
3. Verify required environment variables (never commit real secrets):
   - `NODE_ENV=production`
   - `PORT=5000`
   - `MONGODB_URI=<your Atlas URI>`
   - `JWT_SECRET=<strong random secret>`
   - `JWT_EXPIRES_IN=7d`
   - `CLIENT_URL=https://spendsense-frontend-wdck.onrender.com` (trailing slashes are now stripped automatically)
   - `RESEND_API_KEY=<your Resend API key>`
   - `EMAIL_FROM=<verified sender>`
   - `OTP_SECRET=<strong random secret>`
4. Verify the frontend static site env var:
   - `VITE_API_URL=https://spendsense-98l5.onrender.com/api` (client now auto-appends `/api` if omitted)
5. Trigger a manual deploy of the backend service and verify `GET /api/health` returns `200 OK` with `"database": "connected"`.

A blueprint template is provided at `render.yaml` and SPA rewrite routing at `client/public/_redirects`.

## Safe MongoDB Budget Index Migration (Stage F4)
Existing databases contain the legacy unique index:
`user_1_category_1_month_1` (`{ user: 1, category: 1, month: 1 }, { unique: true }`).

Stage F3/F4 uses the partial unique index:
`user_1_category_1_startDate_1_endDate_1` (`{ user: 1, category: 1, startDate: 1, endDate: 1 }`, `unique: true`, `partialFilterExpression: { startDate: { $type: "string" }, endDate: { $type: "string" } }`).

### Dry-Run First (Read-Only, Safe)
```bash
cd server
node scripts/migrateBudgetIndexes.js
```

### Apply Only After Explicit Review & Approval (No Documents Deleted or Modified)
```bash
cd server
node scripts/migrateBudgetIndexes.js --apply --confirm-drop-legacy-index
```
All 6 existing December 2026 legacy monthly budgets remain untouched.

## Local Development Commands
```bash
npm run install:all
npm run dev          # Starts server (:5000) and client (:5173)
npm.cmd test         # Runs full Vitest unit + integration suite (in-memory MongoDB)
npm.cmd run build    # Builds frontend into client/dist
```
