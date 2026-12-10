#!/usr/bin/env node
/**
 * Turns an "Add a monitored site" issue into a change to .upptimerc.yml.
 *
 * Runs inside the Add site workflow. The issue body is data, not script: every
 * value is validated here and then handed to scripts/sites.mjs as an argument
 * array, never interpolated into a shell string.
 *
 * Environment:
 *   ISSUE_BODY           full issue body
 *   ISSUE_ASSOCIATION    author_association of the issue author
 *   ISSUE_AUTHOR         login, for error messages
 *   GITHUB_OUTPUT        set by the runner; receives name, url, slug
 */
import { appendFileSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG = resolve(ROOT, ".upptimerc.yml");
const WRITERS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const fail = (message) => {
  console.error(`error ${message}`);
  process.exit(1);
};

const association = process.env.ISSUE_ASSOCIATION ?? "NONE";
if (!WRITERS.has(association)) {
  fail(
    `@${process.env.ISSUE_AUTHOR ?? "this account"} has "${association}" access. ` +
      "Only repository collaborators can add a monitored site.",
  );
}

/* ---- read the issue form ------------------------------------------------ */

const fields = new Map();
let heading = null;
for (const line of (process.env.ISSUE_BODY ?? "").split(/\r?\n/)) {
  const match = line.match(/^###\s+(.+?)\s*$/);
  if (match) {
    heading = match[1].toLowerCase();
    fields.set(heading, []);
    continue;
  }
  if (heading) fields.get(heading).push(line);
}

const read = (label) => (fields.get(label) ?? []).join("\n").trim();
const blank = (value) => !value || value === "_No response_";

const name = read("site name");
const rawUrl = read("website url");
const rawSlug = read("slug (optional)");

/* ---- validate ----------------------------------------------------------- */

if (blank(name)) fail("the issue has no site name");
if (name.length > 60) fail("the site name is longer than 60 characters");
if (/[\r\n]/.test(name)) fail("the site name must be a single line");
if (/^[-#*]/.test(name)) fail("the site name cannot start with -, #, or *");

if (blank(rawUrl)) fail("the issue has no website URL");
let url;
try {
  url = new URL(rawUrl);
} catch {
  fail(`"${rawUrl}" is not a valid URL`);
}
if (!["http:", "https:"].includes(url.protocol)) {
  fail(`unsupported protocol "${url.protocol}" — use http or https`);
}
if (!url.hostname.includes(".")) fail(`"${url.hostname}" does not look like a hostname`);

const slug = blank(rawSlug) ? "" : rawSlug.trim().toLowerCase();
if (slug && !SLUG_RE.test(slug)) {
  fail(`"${slug}" is not a valid slug — use lowercase letters, numbers, and single dashes`);
}

/* ---- edit the configuration -------------------------------------------- */

const args = ["scripts/sites.mjs", "add", name, url.toString()];
if (slug) args.push("--slug", slug);

const edit = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });
if (edit.status !== 0) {
  const reason = (edit.stderr || edit.stdout || "scripts/sites.mjs add failed").trim();
  fail(reason.replace(/^error\s+/i, ""));
}

const doc = parseDocument(readFileSync(CONFIG, "utf8"));
if (doc.errors.length) fail(`.upptimerc.yml is not valid YAML: ${doc.errors[0].message}`);

const sites = doc.toJS()?.sites ?? [];
const added = sites.at(-1);
if (!added?.slug) fail("the site was not written to .upptimerc.yml");

console.log(`added ${added.name} ${added.url} (${added.slug})`);

const output = process.env.GITHUB_OUTPUT;
if (output) {
  appendFileSync(output, `name=${added.name}\nurl=${added.url}\nslug=${added.slug}\n`);
}
