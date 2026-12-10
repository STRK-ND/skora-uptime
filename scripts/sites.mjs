#!/usr/bin/env node
/**
 * Site management for the Skora Infotech uptime monitor.
 *
 *   node scripts/sites.mjs list
 *   node scripts/sites.mjs validate
 *   node scripts/sites.mjs add "Clinic Name" https://example.com [--slug clinic-name]
 *   node scripts/sites.mjs remove <slug>
 *   node scripts/sites.mjs import sites.txt     # lines of: Name | https://url
 *
 * Edits .upptimerc.yml in place, preserving comments and formatting.
 * Nothing here talks to GitHub — commit and push to apply.
 */
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument } from "yaml";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG_PATH = join(ROOT, ".upptimerc.yml");
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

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

const die = (message) => {
  console.error(`${red("error")} ${message}`);
  process.exit(1);
};

export const slugify = (name) =>
  name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");

const normalizeUrl = (value) => {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol))
    throw new Error(`unsupported protocol "${url.protocol}" (use http or https)`);
  url.hash = "";
  return url.toString().replace(/\/$/, "");
};

const fingerprint = (value) => {
  const url = new URL(value);
  return `${url.hostname.replace(/^www\./, "").toLowerCase()}${url.pathname.replace(/\/$/, "")}`;
};

async function load() {
  const text = await readFile(CONFIG_PATH, "utf8");
  const doc = parseDocument(text);
  if (doc.errors.length) {
    for (const error of doc.errors) console.error(red(error.message));
    die(".upptimerc.yml is not valid YAML");
  }
  const sites = doc.toJS()?.sites ?? [];
  if (!Array.isArray(sites)) die("`sites` must be a YAML list");
  return { doc, sites };
}

async function save(doc) {
  await writeFile(CONFIG_PATH, doc.toString({ lineWidth: 0 }), "utf8");
}

function assertNewSite(sites, name, url, slug) {
  if (!name || !name.trim()) throw new Error("site name is required");
  if (!url) throw new Error("site URL is required");
  if (!SLUG_RE.test(slug))
    throw new Error(`invalid slug "${slug}" — use lowercase letters, numbers, and dashes`);
  if (sites.some((site) => site.slug === slug))
    throw new Error(`slug "${slug}" already exists (slugs must be unique and permanent)`);
  const target = fingerprint(url);
  const clash = sites.find((site) => {
    try {
      return fingerprint(site.url) === target;
    } catch {
      return false;
    }
  });
  if (clash) throw new Error(`${url} is already monitored as "${clash.name}" (${clash.slug})`);
}

function addSite(doc, sites, { name, url, slug }) {
  const cleanUrl = normalizeUrl(url);
  const finalSlug = slug ? slugify(slug) : slugify(name);
  assertNewSite(sites, name.trim(), cleanUrl, finalSlug);

  const seq = doc.get("sites");
  const node = doc.createNode({ name: name.trim(), url: cleanUrl, slug: finalSlug });
  node.spaceBefore = true; // keep the blank line between entries
  seq.add(node);
  return { name: name.trim(), url: cleanUrl, slug: finalSlug };
}

function printTable(sites) {
  const rows = sites.map((site, index) => ({
    "#": String(index + 1),
    site: site.name ?? "",
    slug: site.slug ?? "(auto)",
    url: site.url ?? "",
  }));
  const width = (key, label) =>
    Math.max(label.length, ...rows.map((row) => row[key].length));
  const sizes = {
    "#": width("#", "#"),
    site: width("site", "SITE"),
    slug: width("slug", "SLUG"),
    url: width("url", "URL"),
  };
  const line = (row) =>
    [
      row["#"].padStart(sizes["#"]),
      bold(row.site.padEnd(sizes.site)),
      cyan(row.slug.padEnd(sizes.slug)),
      dim(row.url.padEnd(sizes.url)),
    ].join("  ");
  console.log(line({ "#": "#", site: "SITE", slug: "SLUG", url: "URL" }));
  console.log(
    dim(
      [
        "-".repeat(sizes["#"]),
        "-".repeat(sizes.site),
        "-".repeat(sizes.slug),
        "-".repeat(sizes.url),
      ].join("  "),
    ),
  );
  rows.forEach((row) => console.log(line(row)));
  console.log(`\n${green("✓")} ${rows.length} site${rows.length === 1 ? "" : "s"} configured`);
}

function validateConfig(doc, sites) {
  const config = doc.toJS();
  const problems = [];
  const warnings = [];

  if (!config.owner) problems.push("missing `owner` (your GitHub username or org)");
  if (!config.repo) problems.push("missing `repo` (GitHub repository name)");
  if (!sites.length) problems.push("`sites` is empty — nothing to monitor");

  const seenSlugs = new Set();
  const seenUrls = new Set();
  sites.forEach((site, index) => {
    const label = `sites[${index}] (${site?.name ?? "unnamed"})`;
    if (!site?.name) problems.push(`${label}: missing name`);
    if (!site?.url) {
      problems.push(`${label}: missing url`);
      return;
    }
    try {
      const url = new URL(site.url);
      if (!["http:", "https:"].includes(url.protocol))
        problems.push(`${label}: unsupported protocol ${url.protocol}`);
      if (url.protocol === "http:")
        warnings.push(`${label}: plain http — uptime works, but users get no TLS`);
      const key = fingerprint(site.url);
      if (seenUrls.has(key)) problems.push(`${label}: duplicate URL ${site.url}`);
      seenUrls.add(key);
    } catch {
      problems.push(`${label}: invalid URL ${site.url}`);
    }
    if (site.slug && !SLUG_RE.test(site.slug))
      problems.push(`${label}: invalid slug "${site.slug}"`);
    const slug = site.slug || slugify(site.name || "");
    if (seenSlugs.has(slug)) problems.push(`${label}: duplicate slug "${slug}"`);
    seenSlugs.add(slug);
  });

  const page = config["status-website"] ?? {};
  if (page.cname && page.baseUrl)
    warnings.push(
      "status-website has both `cname` and `baseUrl` — correct only when the Pages *user site* uses the custom domain",
    );
  if (page.cname && /[/:]/.test(page.cname))
    problems.push("status-website.cname must be a bare hostname (no https:// or path)");
  if (!page.cname && page.baseUrl && config.repo && page.baseUrl !== `/${config.repo}`)
    warnings.push(
      `status-website.baseUrl is "${page.baseUrl}" but repo is "${config.repo}" — GitHub Pages will 404`,
    );
  if (!page.cname && !page.baseUrl)
    warnings.push("status-website has no `cname` or `baseUrl` — pages assets will 404");

  if (!config["status-website"]?.name) warnings.push("status page has no `name`");

  problems.forEach((problem) => console.error(`${red("✗")} ${problem}`));
  warnings.forEach((warning) => console.warn(`${yellow("!")} ${warning}`));

  if (problems.length) return false;
  console.log(
    `${green("✓")} ${sites.length} sites, owner ${bold(config.owner)}, repo ${bold(config.repo)}`,
  );
  if (!warnings.length) console.log(`${green("✓")} no warnings`);
  return true;
}

function usage() {
  console.log(`${bold("Skora uptime — site manager")}

  ${cyan("list")}                             show every monitored site
  ${cyan("validate")}                         check .upptimerc.yml before pushing
  ${cyan("add")} <name> <url> [--slug s]      add one site
  ${cyan("remove")} <slug|name>               remove one site
  ${cyan("import")} <file>                    bulk add: "Name | https://url" per line

Edit ${dim(".upptimerc.yml")} only through these commands, then commit + push.
Slugs are permanent — they name the history, API, and graph files.`);
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const { doc, sites } = await load();

  switch (command) {
    case "list":
      printTable(sites);
      return;

    case "validate": {
      const ok = validateConfig(doc, sites);
      process.exitCode = ok ? 0 : 1;
      return;
    }

    case "add": {
      const slugFlag = args.indexOf("--slug");
      const slug = slugFlag === -1 ? undefined : args[slugFlag + 1];
      const positional = slugFlag === -1 ? args : args.filter((_, i) => i !== slugFlag && i !== slugFlag + 1);
      const [name, url] = positional;
      if (!name || !url) {
        usage();
        die('add needs a name and a URL, e.g. add "New Clinic" https://newclinic.com');
      }
      const added = addSite(doc, sites, { name, url, slug });
      await save(doc);
      console.log(`${green("✓")} added ${bold(added.name)} ${dim(added.url)}`);
      console.log(`  slug: ${cyan(added.slug)} ${dim("(permanent)")}`);
      console.log(`\nNext: ${bold("npm run validate && npm run check")}, then commit and push.`);
      return;
    }

    case "remove": {
      const target = args[0];
      if (!target) {
        usage();
        die("remove needs a slug or exact site name");
      }
      const index = sites.findIndex(
        (site) =>
          site.slug === target ||
          site.name?.toLowerCase() === target.toLowerCase() ||
          slugify(site.name ?? "") === target,
      );
      if (index === -1) die(`no site matches "${target}" — run: npm run list`);
      const [removed] = sites.splice(index, 1);
      doc.get("sites").delete(index);
      await save(doc);
      console.log(`${green("✓")} removed ${bold(removed.name)} ${dim(removed.slug)}`);
      console.log(
        dim(
          `Historical files under history/${removed.slug}.yml, graphs/${removed.slug}/, and api/${removed.slug}/ are left in place — delete them yourself if you want a clean tree.`,
        ),
      );
      return;
    }

    case "import": {
      const file = args[0];
      if (!file) {
        usage();
        die("import needs a text file");
      }
      const raw = await readFile(resolve(process.cwd(), file), "utf8");
      const lines = raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("#"));
      const results = [];
      for (const line of lines) {
        const [name, url] = line.split(/\s*[|,]\s*/, 2);
        if (!name || !url) {
          console.warn(`${yellow("!")} skipped malformed line: ${line}`);
          continue;
        }
        try {
          results.push(addSite(doc, sites, { name, url }));
          sites.push(results.at(-1)); // keep duplicate checks accurate within this import
        } catch (error) {
          console.warn(`${yellow("!")} skipped ${name}: ${error.message}`);
        }
      }
      if (!results.length) die("nothing imported");
      await save(doc);
      results.forEach((site) =>
        console.log(`${green("✓")} ${bold(site.name)} ${dim(site.url)} (${cyan(site.slug)})`),
      );
      console.log(`\n${results.length} added. Next: ${bold("npm run validate && npm run check")}.`);
      return;
    }

    default:
      usage();
      if (command) die(`unknown command "${command}"`);
  }
}

main().catch((error) => die(error.message));
