const byId = id => document.getElementById(id);
async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}
function showLogin() {
  byId("login-view").hidden = false;
  byId("admin-view").hidden = true;
}
function showAdmin() {
  byId("login-view").hidden = true;
  byId("admin-view").hidden = false;
  loadSites();
}
async function checkSession() {
  try {
    const session = await api("/api/admin/session");
    session.authenticated ? showAdmin() : showLogin();
  } catch { showLogin(); }
}
byId("login-form").addEventListener("submit", async event => {
  event.preventDefault();
  byId("login-error").textContent = "";
  const button = event.currentTarget.querySelector("button");
  button.disabled = true;
  try {
    await api("/api/admin/login", { method: "POST", body: JSON.stringify({ password: byId("password").value }) });
    byId("password").value = "";
    showAdmin();
  } catch (error) {
    byId("login-error").textContent = error.message;
  } finally { button.disabled = false; }
});
byId("logout").addEventListener("click", async () => {
  await api("/api/admin/logout", { method: "POST" });
  showLogin();
});
byId("add-form").addEventListener("submit", async event => {
  event.preventDefault();
  byId("add-message").textContent = "";
  try {
    await api("/api/admin/websites", {
      method: "POST",
      body: JSON.stringify({ name: byId("site-name").value, url: byId("site-url").value })
    });
    byId("add-form").reset();
    byId("add-message").textContent = "Website added successfully.";
    byId("add-message").style.color = "var(--green)";
    loadSites();
  } catch (error) {
    byId("add-message").textContent = error.message;
    byId("add-message").style.color = "var(--red)";
  }
});
async function loadSites() {
  try {
    const sites = await api("/api/admin/websites");
    byId("site-count").textContent = sites.length + (sites.length === 1 ? " site" : " sites");
    byId("admin-sites").innerHTML = sites.map(site => `
      <article class="admin-site-row">
        <div><div class="admin-site-name">${escapeHtml(site.name)}</div><a class="admin-site-url" href="${escapeHtml(site.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(site.url)}</a></div>
        <span class="site-state ${site.enabled ? "enabled-label" : "disabled-label"}">${site.enabled ? "● Enabled" : "○ Paused"}</span>
        <div class="admin-actions">
          <button data-action="toggle" data-id="${site.id}" data-enabled="${site.enabled}">${site.enabled ? "Pause" : "Enable"}</button>
          <button data-action="edit" data-id="${site.id}" data-name="${escapeHtml(site.name)}" data-url="${escapeHtml(site.url)}">Edit</button>
          <button class="danger" data-action="delete" data-id="${site.id}" data-name="${escapeHtml(site.name)}">Delete</button>
        </div>
      </article>`).join("") || '<div class="loading-card">No websites added yet.</div>';
  } catch (error) {
    byId("admin-sites").textContent = error.message;
  }
}
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
byId("admin-sites").addEventListener("click", async event => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const id = button.dataset.id;
  try {
    if (button.dataset.action === "toggle") {
      await api("/api/admin/websites/" + id, { method: "PATCH", body: JSON.stringify({ enabled: button.dataset.enabled !== "true" }) });
    } else if (button.dataset.action === "edit") {
      const name = prompt("Website display name:", button.dataset.name);
      if (name === null) return;
      const url = prompt("Website URL:", button.dataset.url);
      if (url === null) return;
      await api("/api/admin/websites/" + id, { method: "PATCH", body: JSON.stringify({ name, url }) });
    } else if (button.dataset.action === "delete") {
      if (!confirm("Delete " + button.dataset.name + "? Its checks and incidents will also be deleted.")) return;
      await api("/api/admin/websites/" + id, { method: "DELETE" });
    }
    loadSites();
  } catch (error) { alert(error.message); }
});
checkSession();
