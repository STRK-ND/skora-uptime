#!/usr/bin/env node
/**
 * Local preflight — checks every endpoint in .upptimerc.yml from this machine,
 * using the same User-Agent as Upptime ("upptime.js.org") so the result matches
 * what GitHub Actions will see.
 *
 *   node scripts/check.mjs
 *
 * Reports HTTP status, redirects, response time, and TLS certificate expiry.
 * Writes reports/preflight.json and exits non-zero if any site is down.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tls from "node:tls";
import { parseDocument } from "yaml";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG_PATH = join(ROOT, ".upptimerc.yml");
const REPORT_DIR = join(ROOT, "reports");
const USER_AGENT = "upptime.js.org";
const REQUEST_TIMEOUT_MS = 20_000;
const CONCURRENCY = 4;
const SLOW_MS = 3_000;
const HOP_STATUSES = new Set([301, 302, 303, 307, 308]);

const color = (code, text) =>
  process.stdout.isTTY && !process.env.NO_COLOR
    ? `\u001b[${code}m${text}\u001b[0m`
    : text;
const bold = (t) => color("1", t);
const dim = (t) => color("2", t);
const green = (t) => color("32", t);
const red = (t) => color("31", t);
const yellow = (t) => color("33", t);
const cyan = (t) => color("36", t);

const stripAnsi = (value) => value.replace(/\u001b\[[0-9;]*m/g, "");

async function loadSites() {
  const doc = parseDocument(await readFile(CONFIG_PATH, "utf8"));
  if (doc.errors.length) {
    for (const error of doc.errors) console.error(red(error.message));
    throw new Error(".upptimerc.yml is not valid YAML");
  }
  const config = doc.toJS();
  if (!Array.isArray(config.sites) || !config.sites.length)
    throw new Error("no sites configured in .upptimerc.yml");
  return config;
}

const splitUrl = (value) => {
  const url = new URL(value);
  return { hostname: url.hostname, port: url.port || (url.protocol === "https:" ? "443" : "80") };
};

async function tlsInfo(urlString) {
  if (!urlString.startsWith("https:")) return { skipped: true };
  const { hostname, port } = splitUrl(urlString);
  return new Promise((resolvePromise) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolvePromise(value);
    };
    const socket = tls.connect(
      {
        host: hostname,
        port: Number(port),
        servername: hostname,
        rejectUnauthorized: false,
        timeout: 8_000,
      },
      () => {
        const cert = socket.getPeerCertificate();
        if (!cert?.valid_to) return finish({ error: "no certificate" });
        const expires = new Date(cert.valid_to);
        finish({
          validTo: expires.toISOString(),
          daysLeft: Math.round((expires.getTime() - Date.now()) / 86_400_000),
          issuer: cert.issuer?.O ?? cert.issuer?.CN ?? "unknown",
          authorized: socket.authorized,
          authorizationError: socket.authorizationError ?? null,
        });
      },
    );
    socket.on("timeout", () => finish({ error: "TLS handshake timed out" }));
    socket.on("error", (error) => finish({ error: error.code ?? error.message }));
  });
}

function bodyVerdict(site, body) {
  if (site.__dangerous__body_down && body.includes(site.__dangerous__body_down))
    return "down";
  if (site.__dangerous__body_degraded && body.includes(site.__dangerous__body_degraded))
    return "degraded";
  if (
    site.__dangerous__body_down_if_text_missing &&
    !body.includes(site.__dangerous__body_down_if_text_missing)
  )
    return "down";
  if (site.__dangerous__body_degraded_if_text_missing) {
    const needle = site.__dangerous__body_degraded_if_text_missing;
    if (!body.includes(needle)) return "degraded";
  }
  if (site.__dangerous__body_down_if_regex_missing) {
    try {
      if (!new RegExp(site.__dangerous__body_down_if_regex_missing).test(body))
        return "down";
    } catch {
      return "invalid-regex";
    }
  }
  if (site.__dangerous__body_degraded_if_regex_missing) {
    try {
      if (!new RegExp(site.__dangerous__body_degraded_if_regex_missing).test(body))
        return "degraded";
    } catch {
      return "invalid-regex";
    }
  }
  return "up";
}

async function checkSite(site) {
  const started = performance.now();
  const result = {
    name: site.name,
    slug: site.slug ?? null,
    url: site.url,
    status: "down",
    code: null,
    time: null,
    finalUrl: null,
    hops: [],
    tls: null,
    error: null,
    checkedAt: new Date().toISOString(),
  };

  if (typeof site.url !== "string" || site.url.includes("$")) {
    result.error = "URL comes from a repository secret — run this in GitHub Actions";
    return result;
  }
  const method = (site.method ?? "GET").toUpperCase();
  if (!["GET", "HEAD"].includes(method)) {
    result.error = `${method} requests are only checked by GitHub Actions`;
    return result;
  }

  const maxRedirects = Number.isInteger(site.maxRedirects) ? site.maxRedirects : 3;
  const expected = site.expectedStatusCodes ?? null;
  const tlsPromise = tlsInfo(site.url);
  let current = site.url;

  try {
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const response = await fetch(current, {
        method,
        redirect: "manual",
        headers: { "user-agent": USER_AGENT, accept: "*/*" },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      result.hops.push({ url: current, status: response.status });

      if (HOP_STATUSES.has(response.status)) {
        const location = response.headers.get("location");
        if (!location) break;
        current = new URL(location, current).toString();
        continue;
      }

      result.code = response.status;
      result.finalUrl = current;
      const allowed = expected
        ? expected.includes(response.status)
        : response.status >= 200 && response.status < 400;
      if (!allowed) {
        result.error = `unexpected HTTP ${response.status}`;
        break;
      }

      const body = method === "HEAD" ? "" : (await response.text()).slice(0, 512 * 1024);
      const verdict = bodyVerdict(site, body);
      if (verdict === "invalid-regex") {
        result.error = "invalid body regex in .upptimerc.yml";
      } else if (verdict === "down") {
        result.status = "down";
        result.error = "response body matched a down rule";
      } else if (verdict === "degraded") {
        result.status = "degraded";
      } else {
        result.status = response.status >= 400 ? "degraded" : "up";
      }
      break;
    }
    if (result.code === null && !result.error) result.error = "redirect limit exceeded";
  } catch (error) {
    if (error?.name === "TimeoutError") result.error = `timed out after ${REQUEST_TIMEOUT_MS / 1000}s`;
    else if (error?.cause?.code) result.error = error.cause.code;
    else result.error = error?.message ?? String(error);
  }

  result.time = Math.round(performance.now() - started);
  result.tls = await tlsPromise;
  if (result.status === "up" && result.time > SLOW_MS) result.status = "degraded";
  if (result.status !== "down" && result.tls?.error) {
    result.warn = `TLS: ${result.tls.error}`;
  } else if (result.status !== "down" && result.tls?.authorized === false) {
    result.warn = `TLS: ${result.tls.authorizationError ?? "certificate is not trusted"}`;
  }
  return result;
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

const statusLabel = (result) => {
  if (result.status === "down") return red("down");
  if (result.status === "degraded") return yellow("slow");
  return green("up  ");
};

function printReport(results, config) {
  const rows = results.map((result, index) => ({
    "#": String(index + 1),
    site: result.name,
    status: statusLabel(result),
    code: result.code ? String(result.code) : "—",
    time: result.time ? `${result.time}ms` : "—",
    tls: result.tls?.daysLeft !== undefined ? `${result.tls.daysLeft}d` : "—",
    detail:
      result.error ??
      result.warn ??
      (result.finalUrl && result.finalUrl !== result.url ? `→ ${result.finalUrl}` : ""),
  }));

  const width = (key, label) =>
    Math.max(stripAnsi(label).length, ...rows.map((row) => stripAnsi(row[key]).length));
  const widths = {
    "#": width("#", "#"),
    site: width("site", "SITE"),
    status: width("status", "STATUS"),
    code: width("code", "CODE"),
    time: width("time", "TIME"),
    tls: width("tls", "TLS"),
  };

  const header = [
    "#".padStart(widths["#"]),
    "SITE".padEnd(widths.site),
    "STATUS".padEnd(widths.status),
    "CODE".padEnd(widths.code),
    "TIME".padEnd(widths.time),
    "TLS".padEnd(widths.tls),
    "DETAIL",
  ].join("  ");
  console.log(dim(header));
  console.log(dim("-".repeat(stripAnsi(header).length)));

  for (const row of rows) {
    const tlsCell =
      row.tls === "—"
        ? row.tls
        : Number.parseInt(row.tls, 10) < 14
          ? red(row.tls)
          : Number.parseInt(row.tls, 10) < 30
            ? yellow(row.tls)
            : green(row.tls);
    const timeCell =
      row.time === "—"
        ? row.time
        : Number.parseInt(row.time, 10) > SLOW_MS
          ? yellow(row.time)
          : row.time;
    console.log(
      [
        row["#"].padStart(widths["#"]),
        bold(row.site.padEnd(widths.site)),
        row.status.padEnd(widths.status),
        row.code.padEnd(widths.code),
        timeCell.padEnd(widths.time),
        tlsCell.padEnd(widths.tls),
        dim(row.detail),
      ].join("  "),
    );
  }

  const up = results.filter((r) => r.status === "up").length;
  const slow = results.filter((r) => r.status === "degraded").length;
  const down = results.filter((r) => r.status === "down").length;
  const timed = results.filter((r) => r.time).map((r) => r.time);
  const average = timed.length
    ? Math.round(timed.reduce((sum, value) => sum + value, 0) / timed.length)
    : 0;
  const tlsSoon = results.filter((r) => r.tls?.daysLeft !== undefined && r.tls.daysLeft < 14);

  console.log(
    `\n${bold(config.owner + "/" + config.repo)}  ${dim(`· ${results.length} sites · avg ${average}ms · ${new Date().toISOString()}`)}`,
  );
  console.log(
    [
      `${green(`${up} up`)}`,
      slow ? `${yellow(`${slow} slow`)}` : null,
      down ? `${red(`${down} down`)}` : null,
      tlsSoon.length ? `${red(`${tlsSoon.length} cert expiring`)}` : null,
    ]
      .filter(Boolean)
      .join(dim(" · ")),
  );
  if (tlsSoon.length) {
    tlsSoon.forEach((result) =>
      console.log(`${yellow("!")} ${result.name}: certificate expires in ${result.tls.daysLeft} days`),
    );
  }
  down &&
    results
      .filter((result) => result.status === "down")
      .forEach((result) => console.log(`${red("✗")} ${result.name}: ${result.error}`));
}

async function main() {
  const config = await loadSites();
  console.log(
    `${bold("Skora Infotech — preflight")}  ${dim(`checking ${config.sites.length} endpoints as "${USER_AGENT}"`)}\n`,
  );
  const results = await mapLimit(config.sites, CONCURRENCY, checkSite);
  printReport(results, config);

  await mkdir(REPORT_DIR, { recursive: true });
  await writeFile(
    join(REPORT_DIR, "preflight.json"),
    `${JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2)}\n`,
    "utf8",
  );
  console.log(dim(`\nReport written to reports/preflight.json`));

  if (results.some((result) => result.status === "down")) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`${red("error")} ${error.message}`);
  process.exit(1);
});
