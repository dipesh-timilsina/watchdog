require("dotenv").config();

const express = require("express");
const session = require("express-session");
const connectPgSimple = require("connect-pg-simple");
const { Pool } = require("pg");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const cron = require("node-cron");
const crypto = require("crypto");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const CHECK_INTERVAL_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15000;
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL?.includes("sslmode=require")
    ? { rejectUnauthorized: false }
    : undefined,
  max: 5,
  idleTimeoutMillis: 10000,
  connectionTimeoutMillis: 10000
});

if (!process.env.DATABASE_URL || !process.env.ADMIN_PASSWORD || !process.env.SESSION_SECRET) {
  console.error("Missing DATABASE_URL, ADMIN_PASSWORD, or SESSION_SECRET environment variable.");
  process.exit(1);
}

if (process.env.TRUST_PROXY === "true") app.set("trust proxy", 1);

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      scriptSrc: ["'self'"],
      imgSrc: ["'self'", "data:", "https:"],
      connectSrc: ["'self'"]
    }
  }
}));
app.use(express.json({ limit: "20kb" }));
app.use(express.urlencoded({ extended: false, limit: "10kb" }));

const PgSession = connectPgSimple(session);
app.use(session({
  store: new PgSession({
    pool,
    tableName: "user_sessions",
    createTableIfMissing: true,
    pruneSessionInterval: 60 * 15
  }),
  name: "watchdog.sid",
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    maxAge: 8 * 60 * 60 * 1000
  }
}));

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Too many login attempts. Try again in 15 minutes." }
});

const DEFAULT_SITES = [
  ["Personal Portfolio", "https://timilsinadipesh.com.np/"],
  ["DT DIGITAL", "https://dipesh-timilsina.github.io/dt-digital/"],
  ["Create MY CV", "https://createmycv.vercel.app/"],
  ["MyEasyBill", "https://myeasybill.vercel.app/"],
  ["BuyList", "https://yourbuylist.vercel.app/"],
  ["MyAppointment", "https://appointmentscheduler.ethiodeploy.app/"],
  ["SyncText", "https://synctext.vercel.app/"]
];

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS websites (
      id BIGSERIAL PRIMARY KEY,
      name VARCHAR(120) NOT NULL,
      url TEXT NOT NULL UNIQUE,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS checks (
      id BIGSERIAL PRIMARY KEY,
      website_id BIGINT NOT NULL REFERENCES websites(id) ON DELETE CASCADE,
      checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      status VARCHAR(12) NOT NULL CHECK (status IN ('UP','DOWN','DEGRADED')),
      status_code INTEGER,
      response_time_ms INTEGER,
      error_message TEXT
    );
    CREATE INDEX IF NOT EXISTS checks_website_checked_idx ON checks(website_id, checked_at DESC);
    CREATE TABLE IF NOT EXISTS incidents (
      id BIGSERIAL PRIMARY KEY,
      website_id BIGINT NOT NULL REFERENCES websites(id) ON DELETE CASCADE,
      started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      ended_at TIMESTAMPTZ,
      reason TEXT
    );
    CREATE INDEX IF NOT EXISTS incidents_active_idx ON incidents(ended_at) WHERE ended_at IS NULL;
  `);

  for (const [name, url] of DEFAULT_SITES) {
    await pool.query(
      "INSERT INTO websites (name, url) VALUES ($1, $2) ON CONFLICT (url) DO NOTHING",
      [name, url]
    );
  }
}

function isValidWebsiteUrl(value) {
  try {
    const parsed = new URL(value);
    return ["http:", "https:"].includes(parsed.protocol) && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

async function checkWebsite(website) {
  const started = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(website.url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: { "User-Agent": "Watchdog-Monitor/1.0 (+personal uptime monitor)" }
    });
    const elapsed = Date.now() - started;
    const status = response.status >= 500 ? "DOWN" : response.status >= 400 ? "DEGRADED" : "UP";
    return { status, statusCode: response.status, responseTimeMs: elapsed, errorMessage: null };
  } catch (error) {
    return {
      status: "DOWN",
      statusCode: null,
      responseTimeMs: Date.now() - started,
      errorMessage: error.name === "AbortError" ? "Request timed out" : String(error.message).slice(0, 500)
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function recordCheck(website, result) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO checks (website_id, status, status_code, response_time_ms, error_message)
       VALUES ($1, $2, $3, $4, $5)`,
      [website.id, result.status, result.statusCode, result.responseTimeMs, result.errorMessage]
    );

    const recent = await client.query(
      "SELECT status FROM checks WHERE website_id = $1 ORDER BY checked_at DESC, id DESC LIMIT 2",
      [website.id]
    );
    const twoFailures = recent.rows.length === 2 && recent.rows.every(row => row.status === "DOWN");

    const active = await client.query(
      "SELECT id FROM incidents WHERE website_id = $1 AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1",
      [website.id]
    );

    if (twoFailures && active.rowCount === 0) {
      await client.query(
        "INSERT INTO incidents (website_id, reason) VALUES ($1, $2)",
        [website.id, result.errorMessage || `HTTP ${result.statusCode || "failure"}`]
      );
    } else if (result.status !== "DOWN" && active.rowCount > 0) {
      await client.query("UPDATE incidents SET ended_at = NOW() WHERE id = $1", [active.rows[0].id]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

let monitoring = false;
async function runMonitoringCycle() {
  if (monitoring) return;
  monitoring = true;
  try {
    const { rows } = await pool.query("SELECT id, name, url FROM websites WHERE enabled = TRUE ORDER BY id");
    await Promise.all(rows.map(async website => {
      try {
        const result = await checkWebsite(website);
        await recordCheck(website, result);
      } catch (error) {
        console.error("Check failed for", website.url, error.message);
      }
    }));
    console.log(`Monitoring cycle completed for ${rows.length} website(s).`);
  } catch (error) {
    console.error("Monitoring cycle error:", error.message);
  } finally {
    monitoring = false;
  }
}

async function weeklyCleanup() {
  try {
    // Keep each website's newest check even if it is older than seven days.
    const removed = await pool.query(`
      DELETE FROM checks c
      WHERE c.checked_at < NOW() - INTERVAL '7 days'
        AND c.id NOT IN (
          SELECT DISTINCT ON (website_id) id
          FROM checks
          ORDER BY website_id, checked_at DESC, id DESC
        )
    `);
    // Keep active incidents; remove only resolved incidents older than seven days.
    const incidents = await pool.query(
      "DELETE FROM incidents WHERE ended_at IS NOT NULL AND ended_at < NOW() - INTERVAL '7 days'"
    );
    console.log(`Weekly cleanup complete: ${removed.rowCount} old checks and ${incidents.rowCount} resolved incidents removed.`);
  } catch (error) {
    console.error("Weekly cleanup failed:", error.message);
  }
}

function requireAdmin(req, res, next) {
  if (req.session?.isAdmin) return next();
  return res.status(401).json({ error: "Authentication required." });
}

app.get("/api/health", (_req, res) => res.json({ status: "ok", service: "Watchdog" }));

app.get("/api/public/summary", async (_req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        COUNT(*) FILTER (WHERE w.enabled) AS total,
        COUNT(*) FILTER (WHERE w.enabled AND latest.status = 'UP') AS online,
        COUNT(*) FILTER (WHERE w.enabled AND latest.status = 'DOWN') AS offline,
        COUNT(*) FILTER (WHERE w.enabled AND latest.status = 'DEGRADED') AS degraded,
        COUNT(*) FILTER (WHERE w.enabled AND latest.status IS NULL) AS pending,
        COUNT(*) FILTER (WHERE i.id IS NOT NULL) AS active_incidents
      FROM websites w
      LEFT JOIN LATERAL (
        SELECT status FROM checks WHERE website_id = w.id ORDER BY checked_at DESC, id DESC LIMIT 1
      ) latest ON TRUE
      LEFT JOIN LATERAL (
        SELECT id FROM incidents WHERE website_id = w.id AND ended_at IS NULL LIMIT 1
      ) i ON TRUE
    `);
    res.json(result.rows[0]);
  } catch (error) {
    res.status(500).json({ error: "Unable to load summary." });
  }
});

app.get("/api/public/websites", async (_req, res) => {
  try {
    const result = await pool.query(`
      SELECT w.id, w.name, w.url, latest.status, latest.status_code,
             latest.response_time_ms, latest.checked_at
      FROM websites w
      LEFT JOIN LATERAL (
        SELECT status, status_code, response_time_ms, checked_at
        FROM checks WHERE website_id = w.id ORDER BY checked_at DESC, id DESC LIMIT 1
      ) latest ON TRUE
      WHERE w.enabled = TRUE ORDER BY w.id
    `);
    res.json(result.rows);
  } catch {
    res.status(500).json({ error: "Unable to load websites." });
  }
});

app.get("/api/public/incidents", async (_req, res) => {
  try {
    const result = await pool.query(`
      SELECT i.id, w.name, i.started_at, i.ended_at, i.reason
      FROM incidents i JOIN websites w ON w.id = i.website_id
      ORDER BY i.started_at DESC LIMIT 20
    `);
    res.json(result.rows);
  } catch {
    res.status(500).json({ error: "Unable to load incidents." });
  }
});

app.get("/api/admin/session", (req, res) => res.json({ authenticated: Boolean(req.session?.isAdmin) }));

app.post("/api/admin/login", loginLimiter, async (req, res) => {
  const password = String(req.body.password || "");
  const expected = Buffer.from(process.env.ADMIN_PASSWORD);
  const supplied = Buffer.from(password);
  const valid = expected.length === supplied.length && crypto.timingSafeEqual(expected, supplied);
  if (!valid) return res.status(401).json({ error: "Incorrect password." });

  req.session.regenerate(error => {
    if (error) return res.status(500).json({ error: "Unable to start secure session." });
    req.session.isAdmin = true;
    req.session.save(saveError => {
      if (saveError) return res.status(500).json({ error: "Unable to save session." });
      res.json({ success: true });
    });
  });
});

app.post("/api/admin/logout", requireAdmin, (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("watchdog.sid");
    res.json({ success: true });
  });
});

app.get("/api/admin/websites", requireAdmin, async (_req, res) => {
  const result = await pool.query(`
    SELECT w.*,
      (SELECT status FROM checks WHERE website_id = w.id ORDER BY checked_at DESC, id DESC LIMIT 1) AS latest_status,
      (SELECT checked_at FROM checks WHERE website_id = w.id ORDER BY checked_at DESC, id DESC LIMIT 1) AS last_checked
    FROM websites w ORDER BY w.id
  `);
  res.json(result.rows);
});

app.post("/api/admin/websites", requireAdmin, async (req, res) => {
  const name = String(req.body.name || "").trim();
  const url = String(req.body.url || "").trim();
  if (!name || name.length > 120 || !isValidWebsiteUrl(url)) {
    return res.status(400).json({ error: "Enter a name and a valid HTTP or HTTPS URL." });
  }
  try {
    const result = await pool.query(
      "INSERT INTO websites (name, url) VALUES ($1, $2) RETURNING *",
      [name, url]
    );
    res.status(201).json(result.rows[0]);
  } catch (error) {
    res.status(error.code === "23505" ? 409 : 500).json({
      error: error.code === "23505" ? "This URL is already being monitored." : "Unable to add website."
    });
  }
});

app.patch("/api/admin/websites/:id", requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const name = req.body.name === undefined ? null : String(req.body.name).trim();
  const url = req.body.url === undefined ? null : String(req.body.url).trim();
  const enabled = req.body.enabled === undefined ? null : Boolean(req.body.enabled);
  if (!Number.isSafeInteger(id) || id < 1 || (name !== null && (!name || name.length > 120)) || (url !== null && !isValidWebsiteUrl(url))) {
    return res.status(400).json({ error: "Invalid website details." });
  }
  try {
    const result = await pool.query(`
      UPDATE websites SET
        name = COALESCE($2, name),
        url = COALESCE($3, url),
        enabled = COALESCE($4, enabled),
        updated_at = NOW()
      WHERE id = $1 RETURNING *
    `, [id, name, url, enabled]);
    if (!result.rowCount) return res.status(404).json({ error: "Website not found." });
    res.json(result.rows[0]);
  } catch (error) {
    res.status(error.code === "23505" ? 409 : 500).json({
      error: error.code === "23505" ? "This URL is already registered." : "Unable to update website."
    });
  }
});

app.delete("/api/admin/websites/:id", requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: "Invalid website ID." });
  const result = await pool.query("DELETE FROM websites WHERE id = $1 RETURNING id", [id]);
  if (!result.rowCount) return res.status(404).json({ error: "Website not found." });
  res.json({ success: true });
});

app.get("/api/admin/checks", requireAdmin, async (_req, res) => {
  const result = await pool.query(`
    SELECT c.*, w.name, w.url FROM checks c
    JOIN websites w ON w.id = c.website_id
    ORDER BY c.checked_at DESC LIMIT 500
  `);
  res.json(result.rows);
});

app.use(express.static("public", { extensions: ["html"] }));

async function start() {
  await initializeDatabase();
  app.listen(PORT, () => console.log(`Watchdog running on port ${PORT}`));
  await runMonitoringCycle();
  setInterval(runMonitoringCycle, CHECK_INTERVAL_MS);
  cron.schedule("0 3 * * 0", weeklyCleanup, { timezone: "Asia/Kathmandu" });
  console.log("Monitoring interval: 5 minutes. Weekly cleanup: Sunday 03:00 Asia/Kathmandu.");
}

start().catch(error => {
  console.error("Startup failed:", error);
  process.exit(1);
});
