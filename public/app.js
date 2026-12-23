const $ = id => document.getElementById(id);
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function timeAgo(value) {
  if (!value) return "Not checked yet";
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return Math.floor(seconds / 60) + " min ago";
  if (seconds < 86400) return Math.floor(seconds / 3600) + " hr ago";
  return Math.floor(seconds / 86400) + " days ago";
}
function statusMarkup(status) {
  const key = status === "UP" ? "up" : status === "DOWN" ? "down" : status === "DEGRADED" ? "degraded" : "pending";
  const label = status === "UP" ? "Operational" : status === "DOWN" ? "Offline" : status === "DEGRADED" ? "Degraded" : "Awaiting check";
  return `<span class="status status-${key}"><i></i>${label}</span>`;
}
function percent(value) {
  return value == null ? "—" : Number(value).toFixed(1) + "%";
}
function timelineMarkup(checks) {
  if (!checks?.length) return '<div class="timeline-empty">No recent checks yet</div>';
  const blocks = checks.map(check => {
    const status = check.status === "UP" ? "up" : check.status === "DEGRADED" ? "degraded" : "down";
    const when = new Date(check.checked_at).toLocaleString();
    const detail = check.response_time_ms == null ? check.status : check.status + " · " + check.response_time_ms + " ms";
    return `<span class="timeline-block ${status}" title="${esc(when + " — " + detail)}"></span>`;
  }).join("");
  return `<div class="timeline" aria-label="Recent monitoring checks">${blocks}</div><div class="timeline-labels"><span>Older</span><span>Latest</span></div>`;
}
function sparklineMarkup(checks) {
  const points = (checks || []).filter(c => c.response_time_ms != null && c.status !== "DOWN");
  if (points.length < 2) return '<span class="spark-empty">Not enough response data</span>';
  const values = points.map(p => Number(p.response_time_ms));
  const min = Math.min(...values), max = Math.max(...values), range = Math.max(1, max - min);
  const coords = values.map((v, i) => `${(i / (values.length - 1)) * 180},${34 - ((v - min) / range) * 28}`).join(" ");
  return `<svg class="sparkline" viewBox="0 0 180 40" role="img" aria-label="Response time trend over recent checks"><polyline points="${coords}" /></svg>`;
}
async function loadDashboard() {
  try {
    const [summaryResponse, websitesResponse, incidentsResponse, analyticsResponse] = await Promise.all([
      fetch("/api/public/summary"), fetch("/api/public/websites"), fetch("/api/public/incidents"), fetch("/api/public/analytics")
    ]);
    if (![summaryResponse, websitesResponse, incidentsResponse, analyticsResponse].every(r => r.ok)) throw new Error("Unable to load data");
    const [summary, websites, incidents, analytics] = await Promise.all([
      summaryResponse.json(), websitesResponse.json(), incidentsResponse.json(), analyticsResponse.json()
    ]);
    $("total").textContent = summary.total ?? 0;
    $("online").textContent = summary.online ?? 0;
    $("degraded").textContent = summary.degraded ?? 0;
    $("offline").textContent = summary.offline ?? 0;
    $("uptime24").textContent = percent(analytics.overall?.uptime_24h);
    $("uptime7").textContent = percent(analytics.overall?.uptime_7d);
    $("avgResponse").textContent = analytics.overall?.avg_response_ms == null ? "—" : Math.round(Number(analytics.overall.avg_response_ms)) + " ms";
    $("activeIncidents").textContent = summary.active_incidents ?? 0;
    const stats = new Map((analytics.sites || []).map(item => [String(item.website_id), item]));
    const history = new Map();
    for (const check of analytics.history || []) {
      const key = String(check.website_id);
      if (!history.has(key)) history.set(key, []);
      history.get(key).push(check);
    }
    $("websites").innerHTML = websites.length ? websites.map(site => {
      const siteStats = stats.get(String(site.id)) || {};
      const checks = history.get(String(site.id)) || [];
      return `
      <article class="site-card compact-site-card" data-site-status="${esc(site.status)}">
        <div class="site-summary-row">
          <span class="site-status-dot status-dot-${site.status === "UP" ? "up" : site.status === "DOWN" ? "down" : site.status === "DEGRADED" ? "degraded" : "pending"}" role="img" aria-label="${esc(site.status)}" title="${esc(site.status)}"></span>
          <div class="site-identity-text">
            <div class="site-name">${esc(site.name)}</div>
            <a class="site-url" href="${esc(site.url)}" target="_blank" rel="noopener noreferrer">${esc(site.url)}</a>
            ${site.error_message ? `<div class="site-error">${esc(site.error_message)}</div>` : ""}
          </div>
          <details class="site-details">
            <summary>Show details</summary>
            <div class="site-details-content">
                <div class="site-history"><div class="history-heading"><span>RECENT CHECKS</span><span>${checks.length} samples · up to 24h</span></div>${timelineMarkup(checks)}</div>
                <div class="site-metrics">
                  <div class="metric"><strong>${site.response_time_ms == null ? "—" : esc(site.response_time_ms + " ms")}</strong><span>LAST RESPONSE</span></div>
                  <div class="metric"><strong>${percent(siteStats.uptime_24h)}</strong><span>UPTIME · 24H</span></div>
                  <div class="metric"><strong>${percent(siteStats.uptime_7d)}</strong><span>UPTIME · 7D</span></div>
                  <div class="metric"><strong>${esc(timeAgo(site.checked_at))}</strong><span>LAST CHECK</span></div>
                  <div class="response-trend"><div class="history-heading"><span>RESPONSE TREND</span><span>Recent checks</span></div>${sparklineMarkup(checks)}</div>
                </div>
              </div>
          </details>
        </div>
      </article>`;
    }).join("") : '<div class="loading-card">No websites are registered yet.</div>';
    $("incidents").innerHTML = incidents.length ? incidents.map(item => `
      <article class="incident-card">
        <div><div class="incident-main">${esc(item.name)} — ${esc(item.reason || "Availability issue")}</div><div class="incident-meta">Started ${esc(new Date(item.started_at).toLocaleString())}${item.ended_at ? " · Resolved " + esc(new Date(item.ended_at).toLocaleString()) : ""}</div></div>
        <span class="incident-state ${item.ended_at ? "" : "active"}">${item.ended_at ? "RESOLVED" : "ONGOING"}</span>
      </article>`).join("") : '<div class="loading-card">No incidents recorded. Looking good.</div>';
    $("updated").textContent = "Updated " + new Date().toLocaleTimeString();
  } catch (error) {
    console.error("Dashboard refresh failed:", error);
    $("websites").innerHTML = '<div class="loading-card">Could not connect to the monitoring service. Please refresh shortly.</div>';
  }
}

// Delegate clicks from the document so the cards remain interactive after refreshes.
document.addEventListener("click", event => {
  const card = event.target.closest("[data-site-filter]");
  if (card) {
    const filter = card.dataset.siteFilter;
    const titles = {ALL:"All monitored websites",UP:"Online websites",DEGRADED:"Degraded websites",DOWN:"Offline websites"};
    const heading = $("websiteHeading");
    const section = $("websiteSection");
    if (!heading || !section) return;
    heading.textContent = titles[filter] || titles.ALL;
    document.querySelectorAll("#websites .site-card").forEach(site => {
      site.hidden = filter !== "ALL" && site.dataset.siteStatus !== filter;
    });
    section.hidden = false;
    section.scrollIntoView({behavior:"smooth",block:"start"});
    return;
  }
  if (event.target.closest("#closeWebsites")) {
    const section = $("websiteSection");
    if (section) section.hidden = true;
    document.querySelector(".summary-grid")?.scrollIntoView({behavior:"smooth",block:"center"});
  }
});
loadDashboard();
setInterval(loadDashboard, 30000);
