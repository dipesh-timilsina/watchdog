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
async function loadDashboard() {
  try {
    const [summaryResponse, websitesResponse, incidentsResponse] = await Promise.all([
      fetch("/api/public/summary"), fetch("/api/public/websites"), fetch("/api/public/incidents")
    ]);
    if (![summaryResponse, websitesResponse, incidentsResponse].every(r => r.ok)) throw new Error("Unable to load data");
    const [summary, websites, incidents] = await Promise.all([
      summaryResponse.json(), websitesResponse.json(), incidentsResponse.json()
    ]);
    $("total").textContent = summary.total ?? 0;
    $("online").textContent = summary.online ?? 0;
    $("degraded").textContent = summary.degraded ?? 0;
    $("offline").textContent = summary.offline ?? 0;
    $("websites").innerHTML = websites.length ? websites.map(site => `
      <article class="site-card">
        <div><div class="site-name">${esc(site.name)}</div><a class="site-url" href="${esc(site.url)}" target="_blank" rel="noopener noreferrer">${esc(site.url)}</a></div>
        <div>${statusMarkup(site.status)}${site.error_message ? `<div class="site-error">${esc(site.error_message)}</div>` : ""}</div>
        <div class="metric"><strong>${site.response_time_ms == null ? "—" : esc(site.response_time_ms + " ms")}</strong><span>RESPONSE</span></div>
        <div class="metric"><strong>${esc(timeAgo(site.checked_at))}</strong><span>LAST CHECK</span></div>
      </article>`).join("") : '<div class="loading-card">No websites are registered yet.</div>';
    $("incidents").innerHTML = incidents.length ? incidents.map(item => `
      <article class="incident-card">
        <div><div class="incident-main">${esc(item.name)} — ${esc(item.reason || "Availability issue")}</div><div class="incident-meta">Started ${esc(new Date(item.started_at).toLocaleString())}${item.ended_at ? " · Resolved " + esc(new Date(item.ended_at).toLocaleString()) : ""}</div></div>
        <span class="incident-state ${item.ended_at ? "" : "active"}">${item.ended_at ? "RESOLVED" : "ONGOING"}</span>
      </article>`).join("") : '<div class="loading-card">No incidents recorded. Looking good.</div>';
    $("updated").textContent = "Updated " + new Date().toLocaleTimeString();
  } catch {
    $("websites").innerHTML = '<div class="loading-card">Could not connect to the monitoring service. Please refresh shortly.</div>';
  }
}
loadDashboard();
setInterval(loadDashboard, 30000);
