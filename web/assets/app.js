/**
 * Skora Infotech — status page.
 *
 * Three layers of truth:
 *   1. history/summary.json      uptime windows and averages recorded by Upptime
 *   2. Actions workflow runs     when the monitor last actually completed
 *   3. a live probe              your browser opens every site, every minute
 *
 * Only the last one is real time, and it is labelled that way. Nothing here
 * writes to the repository and no token is used.
 */

const OWNER = "STRK-ND";
const REPO = "skora-uptime";

const SUMMARY_URL = `https://raw.githubusercontent.com/${OWNER}/${REPO}/HEAD/history/summary.json`;
const API = `https://api.github.com/repos/${OWNER}/${REPO}`;

const SUMMARY_INTERVAL = 60_000; // summary.json
const GITHUB_INTERVAL = 5 * 60_000; // anonymous API budget: 60/hour
const PROBE_TIMEOUT = 8_000;
const PROBE_STAGGER = 90; // space the requests so a slow host cannot block the rest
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
  factMonitor: $("fact-monitor"),
  kpis: $("kpis"),
  kpiUp: $("kpi-up"),
  kpiTotal: $("kpi-total"),
  kpiUpNote: $("kpi-up-note"),
  kpiLive: $("kpi-live"),
  kpiLiveNote: $("kpi-live-note"),
  kpiUptime: $("kpi-uptime"),
  kpiUptimeNote: $("kpi-uptime-note"),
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
  caption: $("probe-caption"),
  globe: $("globe"),
};

const state = {
  sites: [],
  issues: [],
  probes: new Map(), // slug -> { pending, ok, ms, blocked, reason, at }
  lastRun: null, // when the GitHub monitor last finished
  loadedAt: null,
  githubAt: 0,
  firstRender: true,
  busy: false,
  probing: false,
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

const wait = (timeout) => new Promise((resolve) => setTimeout(resolve, timeout));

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
  const response = await fetch(`${SUMMARY_URL}?t=${Date.now()}`, {
    cache: "no-store",
    headers: { accept: "application/json" },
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
    const [issues, runs] = await Promise.all([
      getJSON(`${API}/issues?state=all&per_page=30&sort=created&direction=desc`),
      getJSON(`${API}/actions/workflows/uptime.yml/runs?per_page=1`),
    ]);
    state.issues = issues.filter((issue) => {
      if (issue.pull_request) return false;
      const labels = (issue.labels ?? []).map((label) => (typeof label === "string" ? label : label.name));
      // "Add a site" requests are not incidents.
      return !labels.includes("add-site") && !issue.title.startsWith("[Add site]");
    });
    const latest = runs?.workflow_runs?.[0];
    if (latest) state.lastRun = latest.updated_at ?? latest.created_at ?? null;
    state.githubAt = Date.now();
  } catch {
    // Rate-limited or offline: everything below still works.
  }
}

/* ---------------------------------------------------------------- probing */

async function probe(site) {
  let protocol;
  try {
    protocol = new URL(site.url).protocol;
  } catch {
    return { ok: false, ms: null, reason: "invalid URL" };
  }

  // A page served over https cannot open an http site: the browser blocks it
  // as mixed content before a packet leaves the machine.
  if (protocol !== "https:" && window.location.protocol === "https:") {
    return { ok: false, blocked: true, reason: "monitored over http — browser probe blocked" };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT);
  const started = performance.now();
  try {
    // no-cors: an opaque response still proves the host answered, without
    // needing an Access-Control-Allow-Origin header from every client site.
    await fetch(site.url, {
      mode: "no-cors",
      cache: "no-store",
      redirect: "follow",
      signal: controller.signal,
    });
    return { ok: true, ms: Math.round(performance.now() - started) };
  } catch (error) {
    return { ok: false, ms: Math.round(performance.now() - started), reason: error.name };
  } finally {
    clearTimeout(timer);
  }
}

async function probeAll({ manual = false } = {}) {
  if (state.probing || document.visibilityState === "hidden") return;
  if (!state.sites.length) return;

  state.probing = true;
  state.probes = new Map(state.sites.map((site) => [site.slug, { pending: true }]));
  renderLive();

  if (manual) el.refresh.classList.add("is-spinning");

  await Promise.all(
    state.sites.map(async (site, index) => {
      await wait(index * PROBE_STAGGER);
      const result = await probe(site);
      state.probes.set(site.slug, { ...result, at: Date.now() });
      paintRow(site);
      globe.touch(site.slug, result);
      renderLive();
    }),
  );

  state.probing = false;
  el.refresh.classList.remove("is-spinning");
  renderLive();
  globe.sync(state.sites, state.probes);
}

/* ----------------------------------------------------------------- refresh */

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

  probeAll({ manual });
}

/* --------------------------------------------------------------- rendering */

function renderError() {
  el.error.hidden = false;
  el.error.textContent =
    "Could not read the recorded history from GitHub. The live check below still runs — the uptime percentages may be a moment old.";
  el.live.dataset.live = "error";
  el.liveText.textContent = "History unreachable";
}

function render() {
  const sites = state.sites;
  const total = sites.length;
  const down = sites.filter((site) => site.status !== "up");
  const meanUptime =
    sites.reduce((sum, site) => sum + (pct(site.uptimeMonth) ?? 0), 0) / (total || 1);

  const heroState = down.length === 0 ? "operational" : down.length === total ? "outage" : "degraded";
  document.documentElement.dataset.state = heroState;

  el.state.textContent =
    heroState === "operational"
      ? "All systems operational"
      : heroState === "outage"
        ? "Major service disruption"
        : "Partial service disruption";

  el.facts.hidden = false;
  el.factServices.textContent = String(total);
  el.factUptime.textContent = `${meanUptime.toFixed(2)}%`;
  el.factMonitor.textContent = state.lastRun ? relative(state.lastRun) : "—";

  el.kpis.hidden = false;
  el.kpiUptime.textContent = `${meanUptime.toFixed(2)}%`;
  el.kpiUptimeNote.textContent = "recorded by the GitHub monitor";

  const open = state.issues.filter((issue) => issue.state === "open");
  el.kpiIncidents.textContent = String(open.length);
  el.kpiIncidentsNote.textContent = open.length
    ? "investigating now"
    : !state.githubAt
      ? "loading…"
      : state.issues.length
        ? `${state.issues.length} resolved in total`
        : "none on record";

  el.servicesSub.textContent = `${total} endpoints · live check every 60 seconds`;
  el.live.dataset.live = "ok";

  renderRows();
  renderLive();
  el.incidentsSub.textContent = state.githubAt
    ? `${state.issues.length} recorded via GitHub Issues`
    : "Waiting for the issue tracker.";
  renderIncidents();
  renderStamp();
  globe.sync(sites, state.probes);
  tick();
}

function renderLive() {
  const sites = state.sites;
  const total = sites.length;
  const probes = [...state.probes.values()];
  const pending = probes.filter((probe) => probe.pending).length;
  const blocked = probes.filter((probe) => probe.blocked).length;
  const answered = probes.filter((probe) => probe.ok).length;
  const failed = probes.filter((probe) => !probe.pending && !probe.ok && !probe.blocked);
  const measured = probes.filter((probe) => probe.ok).map((probe) => probe.ms);

  el.kpiUp.textContent = String(answered);
  el.kpiTotal.textContent = `/${total}`;
  el.kpiUpNote.textContent = pending
    ? `${pending} still opening`
    : failed.length
      ? `${failed.length} did not answer from your network`
      : "answered your browser just now";

  const med = median(measured);
  el.kpiLive.textContent = pending && !measured.length ? "—" : med ? ms(med) : "—";
  el.kpiLiveNote.textContent = pending
    ? "measuring…"
    : failed.length
      ? `${failed.length} unreachable`
      : "median from your connection";

  el.live.dataset.live = state.error ? "error" : failed.length ? "warn" : "ok";
  el.liveText.textContent = pending
    ? `Checking ${answered}/${total}`
    : failed.length
      ? `${answered}/${total} answered`
      : `${answered}/${total} live`;

  el.caption.textContent = pending
    ? `Opening ${total} sites · ${pending} left`
    : `${answered}/${total} answered · ${clockUTC(Date.now())} UTC`;

  if (state.probing) {
    el.sub.textContent = `Opening ${total} websites directly from your browser…`;
  } else if (failed.length) {
    el.sub.textContent = `${total - failed.length} of ${total} websites answered your browser just now. ${failed
      .map((probe) => nameOf(probe))
      .filter(Boolean)
      .join(", ")} did not — that can be a real fault or your own network blocking it. Monitor last completed ${relative(
      state.lastRun,
    )}.`;
  } else {
    el.sub.textContent = `${answered} of ${total} client websites answered your browser just now${
      blocked
        ? `; ${blocked} uses a plain http link, so only the GitHub monitor can check it`
        : ""
    }. Monitor last completed ${relative(state.lastRun)}.`;
  }

  el.factMonitor.textContent = state.lastRun ? relative(state.lastRun) : "—";
}

function nameOf(probe) {
  const entry = state.sites.find((site) => state.probes.get(site.slug) === probe);
  return entry?.name ?? null;
}

function renderRows() {
  const query = el.filter.value.trim().toLowerCase();
  const sites = state.sites.filter((site) => {
    if (!query) return true;
    return `${site.name} ${hostOf(site.url)} ${site.slug}`.toLowerCase().includes(query);
  });

  el.rows.replaceChildren();
  el.empty.hidden = sites.length > 0 || !state.sites.length;

  state.rowRefs.clear();
  const fragment = document.createDocumentFragment();
  const entering = state.firstRender;

  sites.forEach((site, index) => {
    const row = document.createElement("a");
    row.className = entering ? "row row--enter" : "row";
    row.style.setProperty("--i", String(index));
    row.href = site.url;
    row.target = "_blank";
    row.rel = "noreferrer";
    row.setAttribute("role", "row");

    const svc = document.createElement("span");
    svc.className = "svc";
    svc.setAttribute("role", "cell");

    const dot = document.createElement("span");
    dot.className = "svc__dot";
    dot.dataset.status = "idle";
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

    const uptimes = document.createElement("span");
    uptimes.className = "row__uptimes";
    const windows = ["24-hour uptime", "7-day uptime", "30-day uptime"];
    [site.uptimeDay, site.uptimeWeek, site.uptimeMonth].forEach((value, cellIndex) => {
      const cell = document.createElement("span");
      cell.className = "uptime";
      cell.setAttribute("role", "cell");
      cell.title = windows[cellIndex];

      const label = document.createElement("span");
      label.className = "uptime__value";
      label.textContent = pct(value) === null ? "—" : `${pct(value).toFixed(2)}%`;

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

    const time = document.createElement("span");
    time.className = "time";
    time.setAttribute("role", "cell");

    const timeValue = document.createElement("span");
    const timeUnit = document.createElement("span");
    timeUnit.className = "time__unit";
    time.append(timeValue, timeUnit);

    const go = document.createElement("span");
    go.className = "go";
    go.setAttribute("aria-hidden", "true");
    go.innerHTML =
      '<svg viewBox="0 0 16 16" width="13" height="13"><path d="M3 8h9M8.5 4.5 12 8l-3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    row.append(svc, uptimes, time, go);
    fragment.append(row);

    state.rowRefs.set(site.slug, { row, dot, timeValue, timeUnit, time });
    paintRow(site);
  });

  state.firstRender = false;
  state.rowRefs = state.rowRefs ?? new Map();
  el.rows.append(fragment);
}

function liveStatus(site) {
  const probe = state.probes.get(site.slug);
  if (!probe || probe.pending) return "idle";
  if (probe.ok) return "up";
  if (probe.blocked) return "idle";
  return site.status === "up" ? "degraded" : "down";
}

function paintRow(site) {
  const refs = state.rowRefs?.get(site.slug);
  if (!refs) return;

  const probe = state.probes.get(site.slug);
  const status = liveStatus(site);
  refs.dot.dataset.status = status;

  if (!probe || probe.pending) {
    refs.timeValue.textContent = "…";
    refs.timeUnit.textContent = "";
    refs.time.dataset.level = "pending";
    refs.time.title = "Live check in progress";
    refs.row.setAttribute("aria-label", `${site.name}, checking now`);
    return;
  }

  if (probe.ok) {
    refs.timeValue.textContent = ms(probe.ms);
    refs.timeUnit.textContent = "now";
    refs.time.dataset.level = probe.ms >= SLOW_MS ? "slow" : "ok";
    refs.time.title = `Your browser reached this site in ${ms(probe.ms)}`;
    refs.row.setAttribute(
      "aria-label",
      `${site.name}, reachable now in ${ms(probe.ms)}, ${site.uptimeMonth} uptime over 30 days`,
    );
  } else {
    refs.timeValue.textContent = ms(site.timeDay ?? site.time);
    refs.timeUnit.textContent = "avg";
    refs.time.dataset.level = "idle";
    refs.time.title = probe.blocked
      ? probe.reason
      : `Your browser could not reach this site (${probe.reason ?? "network error"}). The average is from the GitHub monitor.`;
    refs.row.setAttribute("aria-label", `${site.name}, not reachable from your browser right now`);
  }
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
  const when = state.lastRun ?? state.loadedAt;
  if (!when) return;
  el.stamp.textContent = `monitor last completed ${clockUTC(when)} UTC · ${dateUTC(when)}`;
}

function tick() {
  const when = state.lastRun ?? state.loadedAt;
  if (!when) return;
  const text = relative(when);
  el.factMonitor.textContent = text;
  el.factMonitor.title = `Newest completed monitor run: ${new Date(when).toISOString()}`;
  renderStamp();
}

/* -------------------------------------------------------------- 3D globe */

const globe = (() => {
  const canvas = el.globe;
  if (!canvas) return { sync() {}, touch() {} };

  const ctx = canvas.getContext("2d");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const TILT = -0.34;
  const DUST_COUNT = 460;
  const RIPPLE_MS = 1_300;

  let width = 0;
  let height = 0;
  let radius = 0;
  let dpr = 1;
  let frame = 0;
  let nodes = [];
  let ripples = [];
  let lastPaint = 0;

  const dust = Array.from({ length: DUST_COUNT }, (_, index) => {
    const y = 1 - (index / (DUST_COUNT - 1)) * 2;
    const ring = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = index * Math.PI * (3 - Math.sqrt(5));
    return {
      x: Math.cos(theta) * ring,
      y,
      z: Math.sin(theta) * ring,
      size: 0.5 + Math.random() * 0.7,
      phase: Math.random() * Math.PI * 2,
    };
  });

  function measure() {
    const rect = canvas.getBoundingClientRect();
    dpr = Math.min(2, window.devicePixelRatio || 1);
    width = Math.max(1, rect.width);
    height = Math.max(1, rect.height);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    radius = Math.min(width, height) * 0.44;
  }

  function project(point, spin) {
    const cos = Math.cos(spin);
    const sin = Math.sin(spin);
    const x = point.x * cos - point.z * sin;
    const z = point.x * sin + point.z * cos;

    const cosT = Math.cos(TILT);
    const sinT = Math.sin(TILT);
    const y = point.y * cosT - z * sinT;
    const depth = point.y * sinT + z * cosT;

    const distance = 2.6 + depth;
    const perspective = 2.6 / distance;

    return {
      x: width / 2 + x * radius * perspective,
      y: height / 2 + y * radius * perspective,
      depth,
      front: (1 - depth) / 2,
    };
  }

  function rings(spin) {
    const ringCount = 7;
    for (let r = 0; r < ringCount; r += 1) {
      const latitude = -Math.PI / 2 + (Math.PI / ringCount) * (r + 0.5);
      const ringRadius = Math.cos(latitude);
      const y = Math.sin(latitude);

      ctx.beginPath();
      for (let step = 0; step <= 72; step += 1) {
        const theta = (step / 72) * Math.PI * 2;
        const point = project(
          { x: Math.cos(theta) * ringRadius, y, z: Math.sin(theta) * ringRadius },
          spin,
        );
        if (step === 0) ctx.moveTo(point.x, point.y);
        else ctx.lineTo(point.x, point.y);
      }
      ctx.strokeStyle = "rgba(148, 163, 184, 0.055)";
      ctx.lineWidth = 0.7;
      ctx.stroke();
    }

    for (let m = 0; m < 6; m += 1) {
      const longitude = (m / 6) * Math.PI;
      ctx.beginPath();
      for (let step = 0; step <= 72; step += 1) {
        const latitude = -Math.PI / 2 + (step / 72) * Math.PI;
        const point = project(
          {
            x: Math.cos(latitude) * Math.cos(longitude),
            y: Math.sin(latitude),
            z: Math.cos(latitude) * Math.sin(longitude),
          },
          spin,
        );
        if (step === 0) ctx.moveTo(point.x, point.y);
        else ctx.lineTo(point.x, point.y);
      }
      ctx.strokeStyle = "rgba(148, 163, 184, 0.04)";
      ctx.lineWidth = 0.7;
      ctx.stroke();
    }
  }

  function draw(now) {
    const spin = reduced ? 0.55 : (now * 0.00011) % (Math.PI * 2);
    ctx.clearRect(0, 0, width, height);

    const centerX = width / 2;
    const centerY = height / 2;
    const halo = ctx.createRadialGradient(
      centerX,
      centerY,
      radius * 0.1,
      centerX,
      centerY,
      radius * 1.24,
    );
    halo.addColorStop(0, "rgba(56, 189, 248, 0.12)");
    halo.addColorStop(0.55, "rgba(129, 140, 248, 0.05)");
    halo.addColorStop(1, "rgba(8, 9, 10, 0)");
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(centerX, centerY, radius * 1.24, 0, Math.PI * 2);
    ctx.fill();

    rings(spin);

    for (const dot of dust) {
      const point = project(dot, spin);
      if (point.front <= 0.02) continue;
      const alpha = 0.04 + point.front * 0.3;
      ctx.fillStyle = `rgba(186, 204, 224, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(point.x, point.y, dot.size * (0.6 + point.front * 0.8), 0, Math.PI * 2);
      ctx.fill();
    }

    for (const ripple of ripples) {
      const point = project(ripple.node, spin);
      if (point.front <= 0) continue;
      const progress = Math.min(1, (now - ripple.at) / RIPPLE_MS);
      if (progress >= 1) continue;
      ctx.beginPath();
      ctx.arc(point.x, point.y, 4 + progress * 26, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(45, 212, 167, ${(0.45 * (1 - progress)).toFixed(3)})`;
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }

    const ordered = nodes.slice().sort((a, b) => a.point.depth - b.point.depth);
    for (const node of ordered) {
      const point = project(node.point, spin);
      if (point.front <= 0.01) continue;

      const size = 1.9 + point.front * 2.6;
      const color = node.color;

      ctx.globalAlpha = 0.25 + point.front * 0.75;
      ctx.shadowColor = color;
      ctx.shadowBlur = 10 * point.front;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(point.x, point.y, size, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;

      ctx.strokeStyle = `${color}55`;
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.arc(point.x, point.y, size + 3.2, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    if (reduced) return;
    frame = window.requestAnimationFrame(draw);
  }

  function start() {
    if (frame || reduced) return;
    frame = window.requestAnimationFrame(draw);
  }

  function stop() {
    if (!frame) return;
    window.cancelAnimationFrame(frame);
    frame = 0;
  }

  function paintOnce() {
    if (!reduced) return;
    draw(performance.now());
  }

  function sync(sites) {
    const total = Math.max(1, sites.length);
    nodes = sites.map((site, index) => {
      // Fibonacci sphere keeps every node visible while the globe turns.
      const y = 1 - (index / Math.max(1, total - 1)) * 2;
      const ring = Math.sqrt(Math.max(0, 1 - y * y));
      const theta = index * Math.PI * (3 - Math.sqrt(5));
      const probe = state.probes.get(site.slug);
      return {
        slug: site.slug,
        point: {
          x: Math.cos(theta) * ring,
          y,
          z: Math.sin(theta) * ring,
        },
        color: colorFor(site, probe),
      };
    });
    paintOnce();
  }

  function colorFor(site, probe) {
    if (!probe || probe.pending) return "#5b6470";
    if (probe.ok) return "#2dd4a7";
    if (probe.blocked) return "#5b6470";
    return site.status === "up" ? "#f7b955" : "#ff5c6c";
  }

  function touch(slug, result) {
    const node = nodes.find((entry) => entry.slug === slug);
    if (!node) return;
    const site = state.sites.find((entry) => entry.slug === slug);
    node.color = site ? colorFor(site, { ...result }) : node.color;
    if (result.ok) {
      ripples.push({ node: node.point, at: performance.now() });
      if (ripples.length > 18) ripples.shift();
    }
    paintOnce();
  }

  measure();
  window.addEventListener("resize", () => {
    measure();
    paintOnce();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") stop();
    else if (!reduced) start();
  });

  if (!reduced) start();

  return { sync, touch };
})();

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
  if (Date.now() - (state.loadedAt ?? 0) > SUMMARY_INTERVAL) refresh();
});

/* -------------------------------------------------------------- add a site */

const addSite = (() => {
  const dialog = $("add-site");
  const opener = $("add-site-open");
  const form = $("add-site-form");
  const nameInput = $("new-name");
  const urlInput = $("new-url");
  const slugInput = $("new-slug");
  const preview = $("slug-preview");
  const errorNote = $("add-site-error");
  const submit = $("add-site-submit");

  if (!dialog || !opener) return null;

  const slugify = (value) =>
    value
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/&/g, " and ")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .replace(/-{2,}/g, "-");

  const currentSlug = () => (slugInput.value.trim() ? slugify(slugInput.value) : slugify(nameInput.value));

  function syncPreview() {
    preview.textContent = currentSlug() || "—";
  }

  function showError(message) {
    errorNote.textContent = message;
    errorNote.hidden = false;
  }

  function clearError() {
    errorNote.hidden = true;
    errorNote.textContent = "";
  }

  function submitForm() {
    clearError();

    const name = nameInput.value.trim();
    const rawUrl = urlInput.value.trim();
    const slug = slugInput.value.trim();

    if (name.length < 2) return showError("Give the site a name patients will recognise.");

    let url;
    try {
      url = new URL(rawUrl);
    } catch {
      return showError("That URL is not valid. Include https:// or http://.");
    }
    if (!["http:", "https:"].includes(url.protocol)) return showError("Use an http:// or https:// address.");
    if (!url.hostname.includes(".")) return showError("That hostname does not look complete.");
    if (slug && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
      return showError("The slug may only use lowercase letters, numbers, and single dashes.");
    }

    const params = new URLSearchParams({
      template: "add-site.yml",
      labels: "add-site",
      title: `Add site: ${name}`,
      name,
      url: rawUrl,
      slug: slug || slugify(name),
    });

    window.open(
      `https://github.com/${OWNER}/${REPO}/issues/new?${params.toString()}`,
      "_blank",
      "noopener,noreferrer",
    );
    dialog.close();
  }

  opener.addEventListener("click", () => {
    clearError();
    syncPreview();
    dialog.showModal();
    nameInput.focus();
  });

  nameInput.addEventListener("input", () => {
    if (!slugInput.value.trim()) syncPreview();
  });

  slugInput.addEventListener("input", syncPreview);
  submit.addEventListener("click", submitForm);

  form.addEventListener("submit", (event) => {
    // method="dialog" buttons close the dialog; the primary action is explicit.
    if (event.submitter === submit) event.preventDefault();
  });

  form.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      submitForm();
    }
  });

  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });

  return { open: () => opener.click() };
})();

setInterval(() => {
  if (document.visibilityState !== "visible" || state.probing) return;
  refresh();
}, SUMMARY_INTERVAL);

setInterval(tick, 1000);

state.rowRefs = new Map();
refresh();
