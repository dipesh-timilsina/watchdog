# Watchdog — Personal Edition

A personal website-monitoring dashboard with a public read-only status page and a private, single-owner admin panel.

## Features
- Public dashboard for website availability, latest response times, and incident history.
- Private admin login for adding, editing, pausing, and deleting monitored websites.
- Automatic checks every **5 minutes**, independent of dashboard visitors.
- A website is considered offline only after **two consecutive failed checks**.
- HTTP 2xx/3xx = UP, HTTP 4xx = DEGRADED, HTTP 5xx/network/timeout = DOWN.
- Weekly cleanup at **Sunday 03:00 Nepal time**.
- Cleanup preserves all website records, each website's latest check, and active incidents. Older check details and resolved incidents are removed after seven days.

## Stack
Cloudflare Workers, Workers Static Assets, Neon PostgreSQL, `@neondatabase/serverless`, and plain HTML/CSS/JavaScript.

## Cloudflare schedules
Cloudflare Cron Triggers use UTC:
- `*/5 * * * *` — website checks every five minutes.
- `15 21 * * 6` — Saturday 21:15 UTC, which is Sunday 03:00 in Nepal (UTC+05:45).

Cron changes can take up to 15 minutes to propagate. A scheduled run may be missed while a new trigger is propagating.

## Deploy from GitHub
1. In Cloudflare, open **Workers & Pages** and choose **Create application**.
2. Choose **Connect to Git** and authorize GitHub if prompted.
3. Select the `watchdog` repository and the `main` branch.
4. Set the project root to `/`. The repository contains `wrangler.toml`; use the Wrangler configuration for deployment.
5. Add these Worker secrets in the Cloudflare dashboard under **Settings → Variables and Secrets**:
   - `DATABASE_URL` — your Neon PostgreSQL connection string.
   - `ADMIN_PASSWORD` — a strong, unique admin password.
   - `SESSION_SECRET` — a long random secret (at least 32 random bytes).
6. Deploy. The first Worker request or scheduled run creates the required database tables and inserts the seven default websites. Existing URLs are not duplicated.

Never put real credentials in GitHub or any committed file. For local development, copy `.dev.vars.example` to `.dev.vars` and use test credentials.

## Local development
1. Install Node.js 20 or newer.
2. Run `npm install`.
3. Copy `.dev.vars.example` to `.dev.vars` and fill in the values.
4. Run `npm run dev`.
5. Open the local address printed by Wrangler.

## Routes
- `/` — public dashboard
- `/admin` — private admin login
- `/api/public/*` — read-only public monitoring data
- `/api/admin/*` — authenticated management endpoints
- `/api/health` — service and database health check

## Data retention
Weekly cleanup runs Sunday at 03:00 Nepal time. It preserves website records and URLs, each website's latest check, and active incidents. It removes detailed check records older than seven days and resolved incidents older than seven days.

Uptime statistics and historical charts are not yet included; the dashboard currently shows current status, latest response time, and recent incident history.
