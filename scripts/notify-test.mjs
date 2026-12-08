#!/usr/bin/env node
/**
 * Telegram alert smoke test — proves the bot token and chat ID work before
 * you trust them inside GitHub Actions.
 *
 *   $env:TELEGRAM_BOT_TOKEN="123456:AA..."
 *   $env:TELEGRAM_CHAT_ID="123456789"
 *   node scripts/notify-test.mjs
 *
 * Modes:
 *   (default)      getMe + sendMessage — a real alert lands in the chat
 *   --discover     getMe + getUpdates — prints chat IDs without sending anything
 *   --dry-run      getMe only — validates the token, sends nothing
 *
 * Exit codes: 0 ok · 1 bad token · 2 bad/missing chat ID · 3 send failed
 * The token is never printed, logged, or echoed back.
 */
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const API = "https://api.telegram.org";
const TIMEOUT_MS = 15_000;

const ARGS = new Set(process.argv.slice(2));
const DISCOVER = ARGS.has("--discover");
const DRY_RUN = ARGS.has("--dry-run");

const color = (code, text) =>
  process.stdout.isTTY && !process.env.NO_COLOR
    ? `\u001b[${code}m${text}\u001b[0m`
    : text;
const bold = (t) => color("1", t);
const dim = (t) => color("2", t);
const green = (t) => color("32", t);
const red = (t) => color("31", t);
const yellow = (t) => color("33", t);

const BOT_TOKEN = (process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
const CHAT_ID = (process.env.TELEGRAM_CHAT_ID ?? "").trim();

/** Telegram tokens look like `<bot_id>:<35 url-safe chars>`. */
const looksLikeToken = (value) => /^\d{6,12}:[A-Za-z0-9_-]{30,}$/.test(value);

function fail(message, code) {
  console.error(`${red("error")} ${message}`);
  process.exit(code);
}

async function call(method, { token, body } = {}) {
  const url = `${API}/bot${token}/${method}`;
  const response = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`${method}: HTTP ${response.status} with a non-JSON body`);
  }
  return { status: response.status, ok: response.ok && payload?.ok === true, payload };
}

function explain(payload) {
  const code = payload?.error_code;
  const description = payload?.description ?? "no description";
  if (code === 401) return `${description} — the bot token is wrong or was revoked`;
  if (code === 404) return `${description} — bot not found; check the token`;
  if (code === 400 && /chat not found/i.test(description))
    return `${description} — open the bot in Telegram, press Start, retry`;
  if (code === 403) return `${description} — the bot is blocked or not a member of that chat`;
  return `${description}${code ? ` (${code})` : ""}`;
}

/** Best-effort read of `.upptimerc.yml` so we can echo the exact secret names. */
async function configuredNotificationNames() {
  try {
    const raw = await readFile(join(ROOT, ".upptimerc.yml"), "utf8");
    const block = raw.split(/^secrets:/m)[1];
    if (!block) return [];
    const names = [];
    for (const line of block.split(/\r?\n/)) {
      if (/^\S/.test(line)) break; // dedented — block ended
      const match = line.match(/^\s*-\s*([A-Z0-9_]+)\s*$/);
      if (match) names.push(match[1]);
    }
    return names;
  } catch {
    return [];
  }
}

function printHelp() {
  console.log(
    [
      bold("Telegram alert smoke test"),
      "",
      `${dim("env")}  TELEGRAM_BOT_TOKEN   from @BotFather`,
      `${dim("env")}  TELEGRAM_CHAT_ID     from getUpdates (see --discover)`,
      "",
      `${dim("usage")} node scripts/notify-test.mjs [--discover | --dry-run]`,
      "",
      dim("PowerShell:"),
      dim('  $env:TELEGRAM_BOT_TOKEN="123456:AA..."'),
      dim('  $env:TELEGRAM_CHAT_ID="123456789"'),
      dim("  node scripts/notify-test.mjs"),
    ].join("\n"),
  );
}

async function main() {
  if (ARGS.has("--help") || ARGS.has("-h")) {
    printHelp();
    return;
  }

  if (!BOT_TOKEN) {
    printHelp();
    fail("TELEGRAM_BOT_TOKEN is not set", 1);
  }
  if (!looksLikeToken(BOT_TOKEN)) {
    fail(
      "TELEGRAM_BOT_TOKEN does not look like a bot token (`123456789:AA...`). " +
        "Copy the whole line from @BotFather, including the colon.",
      1,
    );
  }

  // 1. Token check — safe to run in every mode.
  const me = await call("getMe", { token: BOT_TOKEN });
  if (!me.ok) fail(`getMe failed — ${explain(me.payload)}`, 1);
  const bot = me.payload.result;
  console.log(
    `${green("ok")}   bot ${bold(`@${bot.username}`)} ${dim(`(id ${bot.id}, ${bot.first_name ?? "no name"})`)}`,
  );

  if (DRY_RUN) {
    console.log(dim("\n--dry-run: token is valid, nothing sent."));
    return;
  }

  // 2. Chat discovery — no send.
  if (DISCOVER) {
    const updates = await call("getUpdates", { token: BOT_TOKEN });
    if (!updates.ok) fail(`getUpdates failed — ${explain(updates.payload)}`, 2);
    const chats = new Map();
    for (const entry of updates.payload.result ?? []) {
      const chat =
        entry.message?.chat ??
        entry.channel_post?.chat ??
        entry.my_chat_member?.chat ??
        entry.edited_message?.chat;
      if (!chat) continue;
      chats.set(String(chat.id), chat);
    }
    if (!chats.size) {
      console.log(
        yellow("\nno chats yet."),
        "Open the bot in Telegram, press Start, send any message, then run again.",
      );
      return;
    }
    console.log(`\n${bold("chats that have messaged this bot:")}`);
    for (const [id, chat] of chats) {
      const label =
        chat.title ??
        [chat.first_name, chat.last_name].filter(Boolean).join(" ") ??
        chat.username ??
        "unknown";
      console.log(`  ${green(id.padEnd(16))} ${label} ${dim(`(${chat.type})`)}`);
    }
    console.log(
      `\n${dim("set")} $env:TELEGRAM_CHAT_ID="${[...chats.keys()][0]}"`,
    );
    return;
  }

  // 3. Real send.
  if (!CHAT_ID) fail("TELEGRAM_CHAT_ID is not set — run with --discover to find it", 2);
  if (!/^-?\d+$/.test(CHAT_ID)) {
    fail(`TELEGRAM_CHAT_ID must be a number, got ${JSON.stringify(CHAT_ID)}`, 2);
  }

  const text = [
    "Skora Uptime — test alert",
    "",
    "If you can read this, Telegram alerts are wired correctly.",
    `Sent ${new Date().toISOString().replace("T", " ").slice(0, 19)} UTC`,
  ].join("\n");

  const sent = await call("sendMessage", {
    token: BOT_TOKEN,
    body: {
      chat_id: CHAT_ID,
      text,
      disable_web_page_preview: true,
    },
  });
  if (!sent.ok) fail(`sendMessage failed — ${explain(sent.payload)}`, 3);

  const message = sent.payload.result;
  console.log(
    `${green("ok")}   message ${dim(`#${message.message_id}`)} delivered to ` +
      `${bold(message.chat.title ?? message.chat.username ?? String(message.chat.id))}`,
  );

  const names = await configuredNotificationNames();
  const required = ["NOTIFICATION_TELEGRAM", "NOTIFICATION_TELEGRAM_BOT_KEY", "NOTIFICATION_TELEGRAM_CHAT_ID"];
  console.log(`\n${bold("next: store the same values as repository secrets")}`);
  for (const name of required) {
    const allowed = names.includes(name);
    console.log(
      `  ${allowed ? green("allowed") : yellow("missing")} ${name}` +
        (allowed ? "" : dim(" — add to secrets: in .upptimerc.yml")),
    );
  }
  console.log(
    dim(
      "\n  gh secret set NOTIFICATION_TELEGRAM         --body \"true\"\n" +
        "  gh secret set NOTIFICATION_TELEGRAM_BOT_KEY --body \"$env:TELEGRAM_BOT_TOKEN\"\n" +
        "  gh secret set NOTIFICATION_TELEGRAM_CHAT_ID --body \"$env:TELEGRAM_CHAT_ID\"",
    ),
  );
  console.log(`${green("done")} alerts will fire on the next incident.`);
}

main().catch((error) => {
  const message = error?.name === "TimeoutError" ? "request timed out" : error.message;
  fail(message, 3);
});
