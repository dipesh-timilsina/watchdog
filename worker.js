import { neon } from "@neondatabase/serverless";

const DEFAULT_SITES = [
  ["Personal Portfolio", "https://timilsinadipesh.com.np/"],
  ["DT DIGITAL", "https://dipesh-timilsina.github.io/dt-digital/"],
  ["Create MY CV", "https://createmycv.vercel.app/"],
  ["MyEasyBill", "https://myeasybill.vercel.app/"],
  ["BuyList", "https://yourbuylist.vercel.app/"],
  ["MyAppointment", "https://appointmentscheduler.ethiodeploy.app/"],
  ["SyncText", "https://synctext.vercel.app/"]
];
const COOKIE = "watchdog.sid";
const SESSION_SECONDS = 28800;
const TIMEOUT_MS = 12000;
let schemaReady;

function db(env) {
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL is not configured.");
  return neon(env.DATABASE_URL);
}
async function ensureSchema(env) {
  if (!schemaReady) {
    schemaReady = (async () => {
      const sql = db(env);
      const statements = [
        "CREATE TABLE IF NOT EXISTS websites (id BIGSERIAL PRIMARY KEY, name VARCHAR(120) NOT NULL, url TEXT NOT NULL UNIQUE, enabled BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())",
        "CREATE TABLE IF NOT EXISTS checks (id BIGSERIAL PRIMARY KEY, website_id BIGINT NOT NULL REFERENCES websites(id) ON DELETE CASCADE, checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), status VARCHAR(12) NOT NULL CHECK (status IN ('UP','DOWN','DEGRADED')), status_code INTEGER, response_time_ms INTEGER, error_message TEXT)",
        "CREATE INDEX IF NOT EXISTS checks_website_checked_idx ON checks(website_id, checked_at DESC)",
        "CREATE TABLE IF NOT EXISTS incidents (id BIGSERIAL PRIMARY KEY, website_id BIGINT NOT NULL REFERENCES websites(id) ON DELETE CASCADE, started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), ended_at TIMESTAMPTZ, reason TEXT)",
        "CREATE INDEX IF NOT EXISTS incidents_active_idx ON incidents(ended_at) WHERE ended_at IS NULL",
        "CREATE TABLE IF NOT EXISTS admin_sessions (token_hash TEXT PRIMARY KEY, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())",
        "CREATE TABLE IF NOT EXISTS login_attempts (id BIGSERIAL PRIMARY KEY, ip_hash TEXT NOT NULL, attempted_at TIMESTAMPTZ NOT NULL DEFAULT NOW())",
        "CREATE INDEX IF NOT EXISTS login_attempts_ip_time_idx ON login_attempts(ip_hash, attempted_at DESC)"
      ];
      for (const statement of statements) await sql.query(statement);
      for (const site of DEFAULT_SITES) {
        await sql.query("INSERT INTO websites (name, url) VALUES ($1, $2) ON CONFLICT (url) DO NOTHING", site);
      }
    })().catch(error => {
      schemaReady = null;
      throw error;
    });
  }
  return schemaReady;
}
function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers }
  });
}
function cookies(request) {
  const result = {};
  for (const item of (request.headers.get("Cookie") || "").split(";")) {
    const at = item.indexOf("=");
    if (at > 0) result[item.slice(0, at).trim()] = decodeURIComponent(item.slice(at + 1).trim());
  }
  return result;
}
function randomToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("");
}
async function digest(value, secret) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return Array.from(new Uint8Array(signature), b => b.toString(16).padStart(2, "0")).join("");
}
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return mismatch === 0;
}
function cookie(value, age) {
  return COOKIE + "=" + encodeURIComponent(value) + "; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=" + age;
}
async function sessionHash(request, env, sql) {
  const token = cookies(request)[COOKIE];
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const hash = await digest(token, env.SESSION_SECRET);
  const rows = await sql.query("SELECT token_hash FROM admin_sessions WHERE token_hash = $1 AND expires_at > NOW() LIMIT 1", [hash]);
  return rows.length ? hash : null;
}
function validUrl(value) {
  try {
    const u = new URL(value);
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!["http:", "https:"].includes(u.protocol) || !h || u.username || u.password) return false;
    if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local")) return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h)) return false;
    if (h === "::1" || h.startsWith("::ffff:") || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80:")) return false;
    return true;
  } catch { return false; }
}
async function bodyJson(request) {
  try { return await request.json(); } catch { return null; }
}
function httpErrorDescription(status) {
  const descriptions = {400:'Bad Request',401:'Unauthorized',403:'Forbidden',404:'Not Found',405:'Method Not Allowed',408:'Request Timeout',410:'Gone',422:'Unprocessable Content',429:'Too Many Requests',500:'Internal Server Error',501:'Not Implemented',502:'Bad Gateway',503:'Service Unavailable',504:'Gateway Timeout',505:'HTTP Version Not Supported'};
  return descriptions[status] || (status >= 500 ? 'Server Error' : status >= 400 ? 'HTTP Error' : 'Unexpected Response');
}
async function checkWebsite(site) {
  const start = Date.now();
  try {
    const response = await fetch(site.url, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "User-Agent": "Watchdog-Monitor/1.0 (+personal uptime monitor)" }
    });
    const elapsed = Date.now() - start;
    const status = response.status >= 500 ? "DOWN" : response.status >= 400 ? "DEGRADED" : "UP";
    try { await response.body?.cancel(); } catch {}
    return { status, statusCode: response.status, responseTimeMs: elapsed, errorMessage: response.status >= 400 ? 'HTTP ' + response.status + ' — ' + httpErrorDescription(response.status) : null };
  } catch (error) {
    return {
      status: "DOWN",
      statusCode: null,
      responseTimeMs: Date.now() - start,
      errorMessage: error?.name === "TimeoutError" || error?.name === "AbortError" ? "Request timed out" : String(error?.message || "Network error").slice(0, 500)
    };
  }
}
async function recordCheck(sql, site, result) {
  const previous = await sql.query("SELECT status FROM checks WHERE website_id=$1 ORDER BY checked_at DESC,id DESC LIMIT 1", [site.id]);
  await sql.query("INSERT INTO checks (website_id,status,status_code,response_time_ms,error_message) VALUES ($1,$2,$3,$4,$5)", [site.id, result.status, result.statusCode, result.responseTimeMs, result.errorMessage]);
  const active = await sql.query("SELECT id FROM incidents WHERE website_id=$1 AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1", [site.id]);
  if (result.status === "DOWN" && previous[0]?.status === "DOWN" && !active.length) {
    await sql.query("INSERT INTO incidents (website_id,reason) VALUES ($1,$2)", [site.id, result.errorMessage || "Repeated monitoring failure"]);
  } else if (result.status !== "DOWN" && active.length) {
    await sql.query("UPDATE incidents SET ended_at=NOW() WHERE id=$1 AND ended_at IS NULL", [active[0].id]);
  }
}
async function monitor(env) {
  await ensureSchema(env);
  const sql = db(env);
  const sites = await sql.query("SELECT id,name,url FROM websites WHERE enabled=TRUE ORDER BY id");
  const results = await Promise.all(sites.map(async site => {
    const result = await checkWebsite(site);
    await recordCheck(sql, site, result);
    return { url: site.url, status: result.status };
  }));
  console.log("Monitoring cycle completed for " + results.length + " website(s).");
  return results;
}
async function cleanup(env) {
  await ensureSchema(env);
  const sql = db(env);
  await sql.query("DELETE FROM checks c WHERE c.checked_at < NOW() - INTERVAL '7 days' AND c.id NOT IN (SELECT DISTINCT ON (website_id) id FROM checks ORDER BY website_id,checked_at DESC,id DESC)");
  await sql.query("DELETE FROM incidents WHERE ended_at IS NOT NULL AND ended_at < NOW() - INTERVAL '7 days'");
  await sql.query("DELETE FROM admin_sessions WHERE expires_at < NOW()");
  await sql.query("DELETE FROM login_attempts WHERE attempted_at < NOW() - INTERVAL '1 day'");
  console.log("Weekly cleanup completed.");
}
async function api(request, env) {
  await ensureSchema(env);
  const sql = db(env);
  const path = new URL(request.url).pathname;
  const method = request.method;

  if (method === "GET" && path === "/api/health") {
    await sql.query("SELECT 1");
    return json({ status: "ok", service: "Watchdog" });
  }
  if (method === "GET" && path === "/api/public/summary") {
    const rows = await sql.query("SELECT COUNT(*) FILTER (WHERE w.enabled) AS total, COUNT(*) FILTER (WHERE w.enabled AND latest.status='UP') AS online, COUNT(*) FILTER (WHERE w.enabled AND latest.status='DOWN') AS offline, COUNT(*) FILTER (WHERE w.enabled AND latest.status='DEGRADED') AS degraded, COUNT(*) FILTER (WHERE w.enabled AND latest.status IS NULL) AS pending, COUNT(*) FILTER (WHERE i.id IS NOT NULL) AS active_incidents FROM websites w LEFT JOIN LATERAL (SELECT status FROM checks WHERE website_id=w.id ORDER BY checked_at DESC,id DESC LIMIT 1) latest ON TRUE LEFT JOIN LATERAL (SELECT id FROM incidents WHERE website_id=w.id AND ended_at IS NULL LIMIT 1) i ON TRUE");
    return json(rows[0] || {});
  }
  if (method === "GET" && path === "/api/public/websites") {
    const rows = await sql.query("SELECT w.id,w.name,w.url,latest.status,latest.status_code,latest.response_time_ms,latest.error_message,latest.checked_at FROM websites w LEFT JOIN LATERAL (SELECT status,status_code,response_time_ms,error_message,checked_at FROM checks WHERE website_id=w.id ORDER BY checked_at DESC,id DESC LIMIT 1) latest ON TRUE WHERE w.enabled=TRUE ORDER BY w.id");
    return json(rows);
  }
  if (method === "GET" && path === "/api/public/analytics") {
    const [stats, history] = await Promise.all([
      sql.query("SELECT w.id AS website_id, ROUND(100.0 * COUNT(*) FILTER (WHERE c.status = 'UP' AND c.checked_at >= NOW() - INTERVAL '24 hours') / NULLIF(COUNT(*) FILTER (WHERE c.checked_at >= NOW() - INTERVAL '24 hours'),0),1) AS uptime_24h, ROUND(100.0 * COUNT(*) FILTER (WHERE c.status = 'UP' AND c.checked_at >= NOW() - INTERVAL '7 days') / NULLIF(COUNT(*) FILTER (WHERE c.checked_at >= NOW() - INTERVAL '7 days'),0),1) AS uptime_7d, ROUND(AVG(c.response_time_ms) FILTER (WHERE c.status <> 'DOWN' AND c.checked_at >= NOW() - INTERVAL '24 hours')) AS avg_response_ms FROM websites w LEFT JOIN checks c ON c.website_id=w.id WHERE w.enabled=TRUE GROUP BY w.id ORDER BY w.id"),
      sql.query("SELECT w.id AS website_id, CASE WHEN BOOL_OR(c.status='DOWN') THEN 'DOWN' WHEN BOOL_OR(c.status='DEGRADED') THEN 'DEGRADED' ELSE 'UP' END AS status, ROUND(AVG(c.response_time_ms)) AS response_time_ms, MAX(c.checked_at) AS checked_at FROM websites w JOIN checks c ON c.website_id=w.id WHERE w.enabled=TRUE AND c.checked_at >= NOW() - INTERVAL '24 hours' GROUP BY w.id,FLOOR(EXTRACT(EPOCH FROM (NOW()-c.checked_at))/1800) ORDER BY w.id,MAX(c.checked_at) ASC")
    ]);
    const overall = await sql.query("SELECT ROUND(100.0 * COUNT(*) FILTER (WHERE status = 'UP') / NULLIF(COUNT(*),0),1) AS uptime_24h, ROUND(AVG(response_time_ms) FILTER (WHERE status <> 'DOWN')) AS avg_response_ms FROM checks WHERE checked_at >= NOW() - INTERVAL '24 hours'");
    const overall7 = await sql.query("SELECT ROUND(100.0 * COUNT(*) FILTER (WHERE status = 'UP') / NULLIF(COUNT(*),0),1) AS uptime_7d FROM checks WHERE checked_at >= NOW() - INTERVAL '7 days'");
    return json({ sites: stats, history, overall: { ...(overall[0] || {}), uptime_7d: overall7[0]?.uptime_7d ?? null } });
  }
  if (method === "GET" && path === "/api/public/incidents") {
    const rows = await sql.query("SELECT i.id,w.name,i.started_at,i.ended_at,i.reason FROM incidents i JOIN websites w ON w.id=i.website_id ORDER BY i.started_at DESC LIMIT 20");
    return json(rows);
  }

  if (method === "POST" && path === "/api/admin/login") {
    if (!env.ADMIN_PASSWORD || !env.SESSION_SECRET) return json({ error: "Admin secrets are not configured." }, 500);
    const body = await bodyJson(request);
    const password = String(body?.password || "");
    const ipHash = await digest(request.headers.get("CF-Connecting-IP") || "unknown", env.SESSION_SECRET);
    const attempts = await sql.query("SELECT COUNT(*)::int AS count FROM login_attempts WHERE ip_hash=$1 AND attempted_at > NOW() - INTERVAL '15 minutes'", [ipHash]);
    if (Number(attempts[0]?.count || 0) >= 8) return json({ error: "Too many login attempts. Try again in 15 minutes." }, 429);
    if (!safeEqual(password, env.ADMIN_PASSWORD)) {
      await sql.query("INSERT INTO login_attempts (ip_hash) VALUES ($1)", [ipHash]);
      return json({ error: "Incorrect password." }, 401);
    }
    await sql.query("DELETE FROM login_attempts WHERE ip_hash=$1", [ipHash]);
    const token = randomToken();
    const tokenHash = await digest(token, env.SESSION_SECRET);
    await sql.query("INSERT INTO admin_sessions (token_hash,expires_at) VALUES ($1,NOW() + INTERVAL '8 hours')", [tokenHash]);
    return json({ success: true }, 200, { "Set-Cookie": cookie(token, SESSION_SECONDS) });
  }
  if (method === "POST" && path === "/api/admin/logout") {
    const token = cookies(request)[COOKIE];
    if (token && env.SESSION_SECRET) {
      const tokenHash = await digest(token, env.SESSION_SECRET);
      await sql.query("DELETE FROM admin_sessions WHERE token_hash=$1", [tokenHash]);
    }
    return json({ success: true }, 200, { "Set-Cookie": cookie("", 0) });
  }

  if (path.startsWith("/api/admin/")) {
    const authenticated = await sessionHash(request, env, sql);
    if (!authenticated) return json({ error: "Authentication required." }, 401);
    if (method === "GET" && path === "/api/admin/session") return json({ authenticated: true });
    if (method === "GET" && path === "/api/admin/websites") {
      const rows = await sql.query("SELECT w.*,(SELECT status FROM checks WHERE website_id=w.id ORDER BY checked_at DESC,id DESC LIMIT 1) AS latest_status,(SELECT checked_at FROM checks WHERE website_id=w.id ORDER BY checked_at DESC,id DESC LIMIT 1) AS last_checked FROM websites w ORDER BY w.id");
      return json(rows);
    }
    if (method === "POST" && path === "/api/admin/websites") {
      const body = await bodyJson(request);
      const name = String(body?.name || "").trim();
      const websiteUrl = String(body?.url || "").trim();
      if (!name || name.length > 120 || !validUrl(websiteUrl)) return json({ error: "Enter a name and a valid public HTTP or HTTPS URL." }, 400);
      try {
        const rows = await sql.query("INSERT INTO websites (name,url) VALUES ($1,$2) RETURNING *", [name, websiteUrl]);
        return json(rows[0], 201);
      } catch (error) {
        if (error.code === "23505") return json({ error: "This URL is already being monitored." }, 409);
        throw error;
      }
    }
    const match = path.match(/^\/api\/admin\/websites\/(\d+)$/);
    if (match) {
      const id = Number(match[1]);
      if (!Number.isSafeInteger(id) || id < 1) return json({ error: "Invalid website ID." }, 400);
      if (method === "PATCH") {
        const body = await bodyJson(request);
        const name = body?.name === undefined ? null : String(body.name).trim();
        const websiteUrl = body?.url === undefined ? null : String(body.url).trim();
        const enabled = body?.enabled === undefined ? null : Boolean(body.enabled);
        if ((name !== null && (!name || name.length > 120)) || (websiteUrl !== null && !validUrl(websiteUrl))) return json({ error: "Invalid website details." }, 400);
        try {
          const rows = await sql.query("UPDATE websites SET name=COALESCE($2,name),url=COALESCE($3,url),enabled=COALESCE($4,enabled),updated_at=NOW() WHERE id=$1 RETURNING *", [id, name, websiteUrl, enabled]);
          return rows.length ? json(rows[0]) : json({ error: "Website not found." }, 404);
        } catch (error) {
          if (error.code === "23505") return json({ error: "This URL is already registered." }, 409);
          throw error;
        }
      }
      if (method === "DELETE") {
        const rows = await sql.query("DELETE FROM websites WHERE id=$1 RETURNING id", [id]);
        return rows.length ? json({ success: true }) : json({ error: "Website not found." }, 404);
      }
    }
    if (method === "GET" && path === "/api/admin/checks") {
      const rows = await sql.query("SELECT c.*,w.name,w.url FROM checks c JOIN websites w ON w.id=c.website_id ORDER BY c.checked_at DESC LIMIT 500");
      return json(rows);
    }
  }
  return json({ error: "Not found." }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      if (["POST", "PATCH", "DELETE"].includes(request.method) && request.headers.get("Origin") !== url.origin) {
        return json({ error: "Invalid request origin." }, 403);
      }
      try { return await api(request, env); }
      catch (error) {
        console.error("Watchdog request failed:", error?.message || error);
        return json({ error: "The monitoring service could not complete this request." }, 500);
      }
    }
    if (url.pathname === "/admin" || url.pathname === "/admin/") {
      url.pathname = "/admin";
      return env.ASSETS.fetch(new Request(url, request));
    }
    return env.ASSETS.fetch(request);
  },
  async scheduled(controller, env) {
    try {
      if (controller.cron === "*/2 * * * *") await monitor(env);
      if (controller.cron === "15 21 * * 6") await cleanup(env);
    } catch (error) {
      console.error("Scheduled Watchdog task failed:", error?.message || error);
      throw error;
    }
  }
};
