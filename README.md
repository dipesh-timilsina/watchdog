# Watchdog — Personal Edition

A personal website-monitoring dashboard with a public status page and a private, single-owner admin panel.

## Features
- Public dashboard for website availability and response times.
- Private admin login for adding, editing, pausing, and deleting monitored websites.
- Automatic checks every **5 minutes**.
- A website is considered offline only after **two consecutive failed checks**.
- Weekly cleanup every Sunday at 03:00 Asia/Kathmandu.
- Cleanup removes detailed checks older than seven days and resolved incidents older than seven days, while preserving each website's latest check, all registered website records, and active incidents.
- PostgreSQL-backed sessions and monitoring data.

## Stack
Node.js, Express, Neon PostgreSQL, node-cron, and plain HTML/CSS/JavaScript.

## Local setup
1. Install Node.js 20 or newer.
2. Clone this repository.
3. Run `npm install`.
4. Create a Neon PostgreSQL database and copy its pooled connection string.
5. Copy `.env.example` to `.env` and fill in `DATABASE_URL`, a long random `SESSION_SECRET`, and a strong unique `ADMIN_PASSWORD`.
6. Run `npm run dev`.
7. Open `http://localhost:3000`.

Database tables and the initial website list are created automatically on first startup. Existing URLs are not duplicated.

## Routes
- `/` — public dashboard
- `/admin` — private admin login
- `/api/public/*` — read-only public monitoring data
- `/api/admin/*` — authenticated management endpoints

## Deployment
Deploy as a persistent Node.js web service, not as a static-only GitHub Pages site. Configure environment variables in the hosting provider. Set `NODE_ENV=production` and `TRUST_PROXY=true` when deployed behind the provider's HTTPS proxy.

The monitoring process must remain running for checks to execute. A sleeping or stopped host pauses monitoring. The database is not used as a scheduler.

## Data retention
Weekly cleanup runs Sunday at 03:00 Nepal time. It preserves website records and URLs, each website's latest check, and active incidents. It removes detailed check records older than seven days and resolved incidents older than seven days.

Uptime statistics and historical charts are not yet included in this initial version; the public dashboard shows live status, latest response time, and recent incident history.
