/**
 * Skora Infotech — status page.
 *
 * Reads the data Upptime already publishes in this repository:
 *   history/summary.json   — per-site status, uptime windows, latency
 *   issues + commits       — incidents and the timestamp of the newest check
 *
 * Nothing here writes to the repository, and no token is used: every request
 * is an anonymous read from a public source.
 */

const OWNER = "STRK-ND";
const REPO = "skora-uptime";

const SUMMARY_URL = `https://raw.githubusercontent.com/${OWNER}/${REPO}/HEAD/history/summary.json`;
const API = `https://api.github.com/repos/${OWNER}/${REPO}`;

const SUMMARY_INTERVAL = 60_000; // every minute
const GITHUB_INTERVAL = 5 * 60_000; // GitHub's anonymous rate limit is 60/hour
const SLOW_MS = 2_500;

const $ = (id) => document.getElementById(id);

const el = {
  live: $("live"),
  liveText: $("live-text"),
  refresh: $("refresh"),
  state: $("hero-state"),
  sub: $("hero-sub"),
  facts: $("hero-facts"),
  factServices: $("fact-services"),
  factUptime: $("fact-uptime"),
  factLatency: $("fact-latency"),
  kpis: $("kpis"),
  kpiUp: $("kpi-up"),
  kpiTotal: $("kpi-total"),
  kpiUpNote: $("kpi-up-note"),
  kpiFastest: $("kpi-fastest"),
  kpiFastestNote: $("kpi-fastest-note"),
  kpiSlowest: $("kpi-slowest"),
  kpiSlowestNote: $("kpi-slowest-note"),
  kpiIncidents: $("kpi-incidents"),
  kpiIncidentsNote: $("kpi-incidents-note"),
  servicesSub: $("services-sub"),
  rows: $("rows"),
  empty: $("empty"),
  filter: $("filter"),
  incidentList: $("incident-list"),
  incidentsSub: $("incidents-sub"),
  error: $("error"),
  stamp: $("stamp"),
};

const state = {
  sites: [],
  issues: [],
  lastCheck: null,
  loadedAt: null,
  githubAt: 0,
  busy: false,
  error: null,
};

/* ------------------------------------------------------------------ utils */

const pct = (value) => {
  const n = Number.parseFloat(String(value ?? "").replace("%", ""));
  return Number.isFinite(n) ? n : null;
};

const uptimeLevel = (value) => {
  const n = pct(value);
  if (n === null) return "muted";
  if (n >= 99.95) return "ok";
  if (n >= 99) return "warn";
  return "bad";
};

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

const initials = (name) =>
  name
    .replace(/[^\p{L}\p{N} ]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0].toUpperCase())
    .join("");

const ms = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return "—";
  return n >= 10_000 ? `${(n / 1000).toFixed(1)}s` : `${Math.round(n)}ms`;
};

const median = (values) => {
  const list = values.filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (!list.length) return null;
  const mid = Math.floor(list.length / 2);
  return list.length % 2 ? list[mid] : Math.round((list[mid - 1] + list[mid]) / 2);
};

const relative = (timestamp) => {
  if (!timestamp) return "—";
  const seconds = Math.max(0, Math.round((Date.now() - new Date(timestamp).getTime()) / 1000));
  if (seconds < 10) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
};

const duration = (from, to) => {
  const start = new Date(from).getTime();
  const end = to ? new Date(to).getTime() : Date.now();
  const minutes = Math.max(1, Math.round((end - start) / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest ? `${hours}h ${rest}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
};

const clockUTC = (timestamp) =>
  new Date(timestamp).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    hour12: false,
  });

const dateUTC = (timestamp) =>
  new Date(timestamp).toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });

async function getJSON(url, { cache = "no-store" } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(url, {
      cache,
      signal: controller.signal,
      headers: { accept: "application/json" },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

/* --------------------------------------------------------------- fetching */

async function loadSummary() {
  const headers = { accept: "application/json" };
  const response = await fetch(`${SUMMARY_URL}?t=${Date.now()}`, {
    cache: "no-store",
    headers,
  });
  if (!response.ok) throw new Error(`summary.json returned ${response.status}`);
  const sites = await response.json();
  if (!Array.isArray(sites) || !sites.length) throw new Error("summary.json was empty");
  state.sites = sites;
  state.loadedAt = Date.now();
  state.error = null;
}

async function loadGitHub() {
  if (Date.now() - state.githubAt < GITHUB_INTERVAL) return;
  try {
    const [issues, commits] = await Promise.all([
      getJSON(`${API}/issues?state=all&per_page=30&sort=created&direction=desc`),
      getJSON(`${API}/commits?per_page=1`),
    ]);
    state.issues = issues.filter((issue) => !issue.pull_request);
    const latest = commits?.[0]?.commit?.committer?.date;
    if (latest) state.lastCheck = latest;
    state.githubAt = Date.now();
  } catch {
    // Rate-limited or offline: the page still works from summary.json alone.
  }
}

async function refresh({ manual = false } = {}) {
  if (state.busy) return;
  state.busy = true;
  if (manual) el.refresh.classList.add("is-spinning");

  try {
    await loadSummary();
    await loadGitHub();
    render();
  } catch (error) {
    state.error = error.message;
    renderError();
  } finally {
    state.busy = false;
    el.refresh.classList.remove("is-spinning");
  }
}

/* --------------------------------------------------------------- rendering */

function renderError() {
  el.error.hidden = false;
  el.error.textContent =
    "Could not read the latest checks from GitHub. Retrying automatically — the numbers shown below may be a moment old.";
  el.live.dataset.live = "error";
  el.liveText.textContent = "Reconnecting";
}

function render() {
  const sites = state.sites;
  const total = sites.length;
  const up = sites.filter((site) => site.status === "up").length;
  const down = sites.filter((site) => site.status !== "up");
  const slow = sites.filter((site) => Number(site.timeDay ?? site.time) >= SLOW_MS);

  const heroState = down.length === 0 ? "operational" : up === 0 ? "outage" : "degraded";
  document.documentElement.dataset.state = heroState;

  el.state.textContent =
    heroState === "operational"
      ? "All systems operational"
      : heroState === "outage"
        ? "Major service disruption"
        : "Partial service disruption";

  el.sub.textContent =
    heroState === "operational"
      ? `All ${total} client websites answered normally on the most recent check.`
      : `${down.length} of ${total} websites did not respond normally: ${down
          .map((site) => site.name)
          .join(", ")}.`;

  const med = median(sites.map((site) => Number(site.timeDay ?? site.time)));
  const meanUptime =
    sites.reduce((sum, site) => sum + (pct(site.uptimeMonth) ?? 0), 0) / (total || 1);

  el.facts.hidden = false;
  el.factServices.textContent = String(total);
  el.factUptime.textContent = `${meanUptime.toFixed(2)}%`;
  el.factLatency.textContent = med ? ms(med) : "—";

  // KPI strip
  el.kpis.hidden = false;
  el.kpiUp.textContent = String(up);
  el.kpiTotal.textContent = `/${total}`;
  el.kpiUpNote.textContent =
    down.length === 0
      ? slow.length
        ? `${slow.length} slower than ${ms(SLOW_MS)}`
        : "all checks green"
      : down.map((site) => site.name).join(", ");

  const measured = sites.filter((site) => Number(site.timeDay ?? site.time) > 0);
  const fastest = measured.reduce(
    (best, site) => (!best || Number(site.timeDay ?? site.time) < Number(best.timeDay ?? best.time) ? site : best),
    null,
  );
  const slowest = measured.reduce(
    (worst, site) => (!worst || Number(site.timeDay ?? site.time) > Number(worst.timeDay ?? worst.time) ? site : worst),
    null,
  );

  el.kpiFastest.textContent = fastest ? ms(fastest.timeDay ?? fastest.time) : "—";
  el.kpiFastestNote.textContent = fastest ? fastest.name : "—";
  el.kpiSlowest.textContent = slowest ? ms(slowest.timeDay ?? slowest.time) : "—";
  el.kpiSlowestNote.textContent = slowest ? slowest.name : "—";

  const open = state.issues.filter((issue) => issue.state === "open");
  el.kpiIncidents.textContent = String(open.length);
  el.kpiIncidentsNote.textContent = open.length
    ? "investigating now"
    : state.issues.length
      ? `${state.issues.length} resolved in total`
      : "none on record";

  el.servicesSub.textContent = `${total} endpoints · checked every 5 minutes · click a row to open the site`;
  el.live.dataset.live = "ok";

  renderRows();

  el.incidentsSub.textContent = state.githubAt
    ? `${state.issues.length} recorded via GitHub Issues`
    : "Waiting for the issue tracker.";
  renderIncidents();
  renderStamp();
  tick();
}

function renderRows() {
  const query = el.filter.value.trim().toLowerCase();
  const sites = state.sites.filter((site) => {
    if (!query) return true;
    return `${site.name} ${hostOf(site.url)} ${site.slug}`.toLowerCase().includes(query);
  });

  el.rows.replaceChildren();
  el.empty.hidden = sites.length > 0 || !state.sites.length;

  const fragment = document.createDocumentFragment();

  for (const site of sites) {
    const row = document.createElement("a");
    row.className = "row";
    row.href = site.url;
    row.target = "_blank";
    row.rel = "noreferrer";
    row.setAttribute("role", "row");
    row.setAttribute("aria-label", `${site.name}, ${site.status === "up" ? "operational" : "not responding"}`);

    // service identity
    const svc = document.createElement("span");
    svc.className = "svc";
    svc.setAttribute("role", "cell");

    const dot = document.createElement("span");
    dot.className = "svc__dot";
    dot.dataset.status = site.status === "up" ? "up" : site.status === "degraded" ? "degraded" : "down";
    dot.setAttribute("aria-hidden", "true");

    const badge = document.createElement("span");
    badge.className = "svc__badge";
    const img = document.createElement("img");
    img.src = site.icon;
    img.alt = "";
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    img.addEventListener("error", () => {
      img.remove();
      const fallback = document.createElement("span");
      fallback.textContent = initials(site.name);
      badge.append(fallback);
    });
    badge.append(img);

    const body = document.createElement("span");
    body.className = "svc__body";
    const name = document.createElement("span");
    name.className = "svc__name";
    name.textContent = site.name;
    const host = document.createElement("span");
    host.className = "svc__host";
    host.textContent = hostOf(site.url);
    body.append(name, host);

    svc.append(dot, badge, body);

    // uptime trio
    const uptimes = document.createElement("span");
    uptimes.className = "row__uptimes";
    const windows = ["24-hour uptime", "7-day uptime", "30-day uptime"];
    [site.uptimeDay, site.uptimeWeek, site.uptimeMonth].forEach((value, index) => {
      const cell = document.createElement("span");
      cell.className = "uptime";
      cell.setAttribute("role", "cell");
      cell.title = windows[index];

      const label = document.createElement("span");
      label.className = "uptime__value";
      label.textContent = pct(value) === null ? "—" : `${pct(value).toFixed(2)}%`;
      label.setAttribute("aria-label", `${windows[index]}: ${label.textContent}`);

      const bar = document.createElement("span");
      bar.className = "uptime__bar";
      const fill = document.createElement("span");
      fill.className = "uptime__fill";
      fill.dataset.level = uptimeLevel(value);
      fill.style.width = `${Math.min(100, Math.max(0, pct(value) ?? 0))}%`;
      bar.append(fill);

      cell.append(label, bar);
      uptimes.append(cell);
    });

    // response time
    const time = document.createElement("span");
    time.className = "time";
    time.setAttribute("role", "cell");
    const response = Number(site.timeDay ?? site.time);
    time.dataset.level = response >= SLOW_MS ? "slow" : "ok";
    time.textContent = ms(response);
    const unit = document.createElement("span");
    unit.className = "time__unit";
    unit.textContent = "avg";
    time.append(unit);

    // chevron
    const go = document.createElement("span");
    go.className = "go";
    go.setAttribute("aria-hidden", "true");
    go.innerHTML =
      '<svg viewBox="0 0 16 16" width="13" height="13"><path d="M3 8h9M8.5 4.5 12 8l-3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    row.append(svc, uptimes, time, go);
    fragment.append(row);
  }

  el.rows.append(fragment);
}

function renderIncidents() {
  el.incidentList.replaceChildren();

  const issues = state.issues.slice(0, 6);
  if (!issues.length) {
    const empty = document.createElement("li");
    empty.className = "incidents__empty";
    empty.textContent = state.githubAt
      ? "No incidents recorded since this monitor went live."
      : "Loading incident history…";
    el.incidentList.append(empty);
    return;
  }

  for (const issue of issues) {
    const item = document.createElement("li");
    item.className = "incident";

    const date = document.createElement("span");
    date.className = "incident__date";
    date.textContent = dateUTC(issue.created_at);

    const title = document.createElement("span");
    title.className = "incident__title";
    const pill = document.createElement("span");
    pill.className = "status-pill";
    pill.dataset.status = issue.state === "open" ? "down" : "resolved";
    if (issue.state !== "open") {
      pill.style.color = "var(--ok)";
      pill.style.background = "var(--ok-soft)";
    }
    pill.textContent = issue.state === "open" ? "Ongoing" : "Resolved";
    const text = document.createElement("span");
    text.textContent = issue.title.replace(/^[^\p{L}\p{N}]+/u, "");
    title.append(pill, text);

    const meta = document.createElement("span");
    meta.className = "incident__meta";
    meta.textContent =
      issue.state === "open"
        ? `open ${duration(issue.created_at)}`
        : `${duration(issue.created_at, issue.closed_at)} to resolve`;

    const link = document.createElement("a");
    link.className = "incident__link";
    link.href = issue.html_url;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.setAttribute("aria-label", `Open incident report: ${issue.title}`);
    link.innerHTML =
      '<svg viewBox="0 0 16 16" width="12" height="12"><path d="M6 3h7v7M13 3 4 12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    item.append(date, title, meta, link);
    el.incidentList.append(item);
  }
}

function renderStamp() {
  const when = state.lastCheck ?? state.loadedAt;
  if (!when) return;
  el.stamp.textContent = `last check ${clockUTC(when)} UTC · ${dateUTC(when)}`;
}

/* -------------------------------------------------------------------- tick */

function tick() {
  const when = state.lastCheck ?? state.loadedAt;
  if (!when) return;
  const relativeText = relative(when);
  el.liveText.textContent = `Checked ${relativeText}`;
  el.live.title = `Newest check recorded ${new Date(when).toISOString()}`;
  if (state.error) {
    el.live.dataset.live = "error";
    el.liveText.textContent = "Reconnecting";
  }
}

/* ------------------------------------------------------------------- wiring */

el.filter.addEventListener("input", renderRows);

el.refresh.addEventListener("click", () => {
  state.githubAt = 0;
  refresh({ manual: true });
});

document.addEventListener("keydown", (event) => {
  if (event.key === "/" && document.activeElement !== el.filter) {
    event.preventDefault();
    el.filter.focus();
    el.filter.select();
  }
  if (event.key === "Escape" && document.activeElement === el.filter) {
    el.filter.value = "";
    renderRows();
    el.filter.blur();
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (Date.now() - (state.loadedAt ?? 0) > SUMMARY_INTERVAL) {
    state.githubAt = 0;
    refresh();
  }
});

setInterval(() => refresh(), SUMMARY_INTERVAL);
setInterval(tick, 1000);

refresh();
