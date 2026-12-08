#!/usr/bin/env node
/**
 * Local preflight — checks every endpoint in .upptimerc.yml from this machine,
 * using the same User-Agent as Upptime ("upptime.js.org") so the result matches
 * what GitHub Actions will see.
 *
 *   node scripts/check.mjs            # TLS problems become warnings
 *   node scripts/check.mjs --strict   # TLS problems fail the run
 *
 * Reports HTTP status, redirects, response time, and TLS certificate expiry.
 * Writes reports/preflight.json and exits non-zero if any site is down.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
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
const BODY_LIMIT = 512 * 1024;
const STRICT = process.argv.includes("--strict");
const HOP_STATUSES = new Set([301, 302, 303, 307, 308]);
const TLS_ERROR_PATTERN = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/;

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

function requestOnce(urlString, { method, rejectUnauthorized }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const url = new URL(urlString);
    const transport = url.protocol === "https:" ? https : http;
    const request = transport.request(
      url,
      {
        method,
        rejectUnauthorized,
        servername: url.hostname,
        timeout: REQUEST_TIMEOUT_MS,
        headers: { "user-agent": USER_AGENT, accept: "*/*" },
      },
      (response) => {
        const chunks = [];
        let size = 0;
        response.on("data", (chunk) => {
          if (size >= BODY_LIMIT) return;
          chunks.push(chunk);
          size += chunk.length;
        });
        response.on("end", () =>
          resolvePromise({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        response.on("error", rejectPromise);
      },
    );
    request.on("timeout", () => request.destroy(new Error("ETIMEDOUT")));
    request.on("error", rejectPromise);
    request.end();
  });
}

/** Follow redirects the same way Upptime's curl does (max 3 by default). */
async function follow(site, method, rejectUnauthorized) {
  const maxRedirects = Number.isInteger(site.maxRedirects) ? site.maxRedirects : 3;
  const hops = [];
  let current = site.url;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const response = await requestOnce(current, { method, rejectUnauthorized });
    hops.push({ url: current, status: response.status });
    if (HOP_STATUSES.has(response.status)) {
      const location = response.headers.location;
      if (!location) {
        return { code: response.status, finalUrl: current, body: response.body, hops };
      }
      current = new URL(location, current).toString();
      continue;
    }
    return { code: response.status, finalUrl: current, body: response.body, hops };
  }
  throw new Error("redirect limit exceeded");
}

const splitUrl = (value) => {
  const url = new URL(value);
  return {
    hostname: url.hostname,
    port: url.port || (url.protocol === "https:" ? "443" : "80"),
  };
};

function tlsInfo(urlString) {
  if (!urlString.startsWith("https:")) return Promise.resolve({ skipped: true });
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

const describeError = (error) => {
  if (error?.message === "ETIMEDOUT") return `timed out after ${REQUEST_TIMEOUT_MS / 1000}s`;
  return error?.code ?? error?.message ?? String(error);
};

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
    warn: null,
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

  const allowInsecure = Boolean(
    site.__dangerous__disable_verify_peer || site.__dangerous__insecure,
  );
  const tlsPromise = tlsInfo(site.url);
  const expected = site.expectedStatusCodes ?? null;
  let attempt = null;

  try {
    attempt = await follow(site, method, !allowInsecure);
  } catch (error) {
    const code = describeError(error);
    if (!allowInsecure && TLS_ERROR_PATTERN.test(String(code))) {
      // The site answered, but its certificate chain failed validation.
      // Re-check without verification so we can still judge availability.
      try {
        attempt = await follow(site, method, false);
        attempt.tlsBlocked = true;
      } catch (retryError) {
        result.error = describeError(retryError);
      }
    } else {
      result.error = code;
    }
  }

  if (attempt) {
    result.code = attempt.code;
    result.finalUrl = attempt.finalUrl;
    result.hops = attempt.hops;
    const allowed = expected
      ? expected.includes(attempt.code)
      : attempt.code >= 200 && attempt.code < 400;
    if (!allowed) {
      result.error = `unexpected HTTP ${attempt.code}`;
    } else {
      const body = method === "HEAD" ? "" : attempt.body;
      const verdict = bodyVerdict(site, body);
      if (verdict === "invalid-regex") {
        result.error = "invalid body regex in .upptimerc.yml";
      } else if (verdict === "down") {
        result.error = "response body matched a down rule";
      } else {
        result.status = verdict === "degraded" ? "degraded" : "up";
        if (attempt.tlsBlocked) {
          result.status = "warn";
          result.warn = "TLS chain not trusted — strict clients fail (browsers may still work)";
        }
      }
    }
  }

  result.time = Math.round(performance.now() - started);
  result.tls = await tlsPromise;

  if (result.status === "up" && result.time > SLOW_MS) result.status = "degraded";
  if (!result.error) {
    if (result.tls?.error) result.warn = `TLS: ${result.tls.error}`;
    else if (result.tls?.authorized === false) {
      result.warn = allowInsecure
        ? "TLS chain not trusted (verification skipped in monitor config)"
        : "TLS chain not trusted";
    }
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
  if (result.status === "warn") return yellow("tls! ");
  return green("up   ");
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
    const days = row.tls === "—" ? null : Number.parseInt(row.tls, 10);
    const tlsCell =
      days === null ? row.tls : days < 14 ? red(row.tls) : days < 30 ? yellow(row.tls) : green(row.tls);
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
  const warn = results.filter((r) => r.status === "warn").length;
  const down = results.filter((r) => r.status === "down").length;
  const timed = results.filter((r) => r.time).map((r) => r.time);
  const average = timed.length
    ? Math.round(timed.reduce((sum, value) => sum + value, 0) / timed.length)
    : 0;
  const tlsSoon = results.filter((r) => r.tls?.daysLeft !== undefined && r.tls.daysLeft < 14);

  console.log(
    `\n${bold(`${config.owner}/${config.repo}`)}  ${dim(`· ${results.length} sites · avg ${average}ms · ${new Date().toISOString()}`)}`,
  );
  console.log(
    [
      green(`${up} up`),
      slow ? yellow(`${slow} slow`) : null,
      warn ? yellow(`${warn} tls`) : null,
      down ? red(`${down} down`) : null,
      tlsSoon.length ? red(`${tlsSoon.length} cert expiring`) : null,
    ]
      .filter(Boolean)
      .join(dim(" · ")),
  );
  if (tlsSoon.length) {
    tlsSoon.forEach((result) =>
      console.log(`${yellow("!")} ${result.name}: certificate expires in ${result.tls.daysLeft} days`),
    );
  }
  results
    .filter((result) => result.status === "down")
    .forEach((result) => console.log(`${red("✗")} ${result.name}: ${result.error}`));

  return { up, slow, warn, down };
}

async function main() {
  const config = await loadSites();
  console.log(
    `${bold("Skora Infotech — preflight")}  ${dim(`checking ${config.sites.length} endpoints as "${USER_AGENT}"${STRICT ? " (strict TLS)" : ""}`)}\n`,
  );
  const results = await mapLimit(config.sites, CONCURRENCY, checkSite);
  const counts = printReport(results, config);

  await mkdir(REPORT_DIR, { recursive: true });
  await writeFile(
    join(REPORT_DIR, "preflight.json"),
    `${JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2)}\n`,
    "utf8",
  );
  console.log(dim(`\nReport written to reports/preflight.json`));

  if (counts.down > 0 || (STRICT && counts.warn > 0)) process.exitCode = 1;
}

main().catch((error) => {
  console.error(`${red("error")} ${error.message}`);
  process.exit(1);
});
