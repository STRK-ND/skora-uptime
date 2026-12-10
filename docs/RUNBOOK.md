# Runbook — Skora Infotech website monitoring

Everything needed to run, extend, and debug this monitor. Written for one operator
(you) but safe to hand to a teammate.

- **Repository:** https://github.com/STRK-ND/skora-uptime
- **Status page:** https://strk-nd.github.io/skora-uptime
- **Incidents:** https://github.com/STRK-ND/skora-uptime/issues
- **Config:** [`.upptimerc.yml`](../.upptimerc.yml) — the only file you edit

> **Deployed 2026-12-08.** 14 sites monitored. Open server-side TLS work: Adya Group
> renewal due 2026-12-10, Ashutosh Jha incomplete chain, Dental Cure broken HTTPS
> (monitored over HTTP until fixed). A stale account-level custom Pages domain was
> removed because it had no DNS records and redirected every Pages site into a 404;
> see §10 to move the status page onto `status.skorainfotech.co.uk` later.

---

## 1. How it works

```
                    every 5 minutes
                          │
        ┌─────────────────▼─────────────────┐
        │  GitHub Actions — Uptime CI       │
        │  GET each URL as "upptime.js.org"  │
        └───────┬───────────────┬───────────┘
                │               │
      site is up│               │site is down
                ▼               ▼
   history/<slug>.yml     opens a GitHub Issue
   api/<slug>/*.json      (assignee: you, label: status)
   graphs/<slug>/*.png    + notification (if configured)
                │               │
                └───────┬───────┘
                        ▼
              Summary CI → README table
              Static Site CI → GitHub Pages
                        │
                        ▼
              status page + history/<slug>
```

| Workflow | Schedule (UTC) | Job |
| --- | --- | --- |
| Uptime CI | every 5 min | Check all sites, write history, open/close issues |
| Static Site CI | 01:00 daily + on push | Rebuild the legacy Upptime page (not published) |
| Status Page | on push to `web/**` | Build `web/` and deploy it with Pages actions |
| Add site | on an issue labeled `add-site` | Validate the request, edit `.upptimerc.yml`, open a PR |
| Refresh after config change | on `.upptimerc.yml` push | Start a check immediately, then rebuild the summary |
| Summary CI | 00:00 daily | Rebuild `README.md` table + `history/summary.json` |
| Graphs CI | 00:00 daily | Rebuild response-time PNGs |
| Response Time CI | 23:00 daily | Rebuild response-time aggregates |
| Setup CI | on `.upptimerc.yml` change | Regenerate workflows, history, graphs, site |

Schedules live under `workflowSchedule` in `.upptimerc.yml`. GitHub cannot schedule
anything faster than 5 minutes, and runs can be delayed a few minutes at peak times.

---

## 2. One-time setup checklist

**Already completed for this repository on 2026-12-08.** Kept here so the setup
can be reproduced for a second brand or a fresh account.

### 2.1 Push the repository

```powershell
cd "D:\skorasoft sites\upptimeupptime"
git init -b main
git add .
git commit -m "Initial uptime monitor for 14 websites"
gh repo create STRK-ND/skora-uptime --public --source=. --push
```

Public is deliberate: GitHub Actions minutes are free for public repos, and the
status page is public anyway. A private repo needs a paid plan **and** paid Actions
minutes (~3,000/month with the default schedule) and `status-website.publish: true`.

### 2.2 Enable Actions

Actions is on by default for new repos. Confirm at
`https://github.com/STRK-ND/skora-uptime/actions` — if GitHub shows a
"workflows aren't being run" banner, click **I understand my workflows, enable them**.

### 2.3 Add the `GH_PAT` secret

Upptime commits history, opens issues, and dispatches other workflows. The default
`GITHUB_TOKEN` cannot trigger downstream workflows, so use a fine-grained PAT:

1. GitHub → **Settings** → **Developer settings** → **Personal access tokens** →
   **Fine-grained tokens** → **Generate new token**
2. Resource owner: `STRK-ND`
3. Repository access: **Only select repositories** → `skora-uptime`
4. Repository permissions: **Read and write** for
   **Actions**, **Contents**, **Issues**, **Workflows**
5. Expiration: 90 days (set a calendar reminder to rotate — see §11)
6. Copy the token, then:

```powershell
gh secret set GH_PAT --repo STRK-ND/skora-uptime
# paste the token at the prompt
```

### 2.4 Enable GitHub Pages

```powershell
gh api --method POST repos/STRK-ND/skora-uptime/pages `
  -f "source[branch]=gh-pages" -f "source[path]=/"
```

Or in the UI: **Settings → Pages → Deploy from a branch → `gh-pages` → `/ (root)` → Save**.
If the branch does not exist yet, run Setup CI first (§2.5) and then enable Pages.

### 2.5 Run Setup CI once

```powershell
gh workflow run "Setup CI" --repo STRK-ND/skora-uptime
gh run list --repo STRK-ND/skora-uptime --limit 5
```

This creates `history/<slug>.yml`, `api/`, `graphs/`, the README table, and
rebuilds the workflows from `.upptimerc.yml` (including the strict empty `secrets`
allowlist). Expect 2–4 minutes. Then let **Static Site CI** publish.

### 2.6 Verify

```powershell
npm run validate
npm run check
gh run list --repo STRK-ND/skora-uptime --limit 10
```

Open https://strk-nd.github.io/skora-uptime — all 14 sites should be listed with
history links. Click one site's history graph to confirm data is flowing.

---

## 3. Adding a website (the everyday flow)

### Option A — script (recommended)

```powershell
npm run add -- "New Clinic" https://newclinic.com
npm run validate
npm run check
git add .upptimerc.yml
git commit -m "Add New Clinic"
git push
```

The script:

- normalizes the URL (strips the trailing slash),
- derives a permanent slug (`new-clinic`) or accepts `--slug`,
- rejects duplicate URLs and duplicate slugs,
- inserts the entry in place, preserving all comments.

### Option B - edit YAML by hand

```yaml
sites:
  - name: New Clinic
    url: https://newclinic.com
    slug: new-clinic
```

Two websites on one domain (e.g. `/blog`) need distinct slugs. Two entries for the
same domain are fine if the paths differ — duplicate detection compares host + path.

### Option C — bulk import

Create `sites.txt`:

```
New Clinic | https://newclinic.com
Second Clinic | https://secondclinic.in
```

```powershell
node scripts/sites.mjs import sites.txt
npm run validate
```

### Option D - from the status page panel (no local setup)

Open https://strk-nd.github.io/skora-uptime, click **Add a site**, and fill in the
name, URL, and optional slug. The button opens a prefilled GitHub issue
(`.github/ISSUE_TEMPLATE/add-site.yml`); submitting it is the whole request.

- The **Add site** workflow validates the issue, edits `.upptimerc.yml` on a
  branch, and opens a pull request. Only issues from collaborators are accepted.
- Merging that pull request runs Setup CI, then **Refresh after config change**
  starts an immediate check and rebuilds the summary, so the site appears on the
  page in about two minutes instead of waiting for the next daily summary.
- The issue closes automatically when the pull request merges.

The page's form only *prefills* the issue. It never holds a token and never writes
to the repository, so a public visitor can draft a request but cannot change the
monitor.

### What happens after you push

1. **Setup CI** (triggered by the `.upptimerc.yml` change) creates the new
   `history/<slug>.yml`, `api/<slug>/`, and `graphs/<slug>/`.
2. **Static Site CI** rebuilds the status page with the new row.
3. The first **Uptime CI** run (within 5 minutes) records the first data point.

`history/summary.json` and `README.md` refresh on the next Summary CI run (00:00 UTC)
or whenever Setup CI runs.

**Rename vs slug:** changing `name` is safe and only changes the label. Changing
`slug` creates a new site from zero and orphans the old history — don't do it.

### Removing a website

```powershell
npm run remove -- new-clinic
npm run validate
git add -A
git commit -m "Remove New Clinic"
git push
```

The script leaves `history/<slug>.yml`, `api/<slug>/`, and `graphs/<slug>/` on disk.
Delete those folders manually for a clean tree; Git history keeps the record either way.

---

## 4. Reading the status page

| Status | Meaning |
| --- | --- |
| 🟩 Up | HTTP 2xx/3xx within 5 minutes, response under the degraded threshold |
| 🟨 Degraded | Reachable but slow (>60 s by default) or matched a body rule |
| 🟥 Down | Timeout, DNS failure, TLS failure, or unexpected HTTP status |

Downtime issues are labelled `status` and assigned to you. Upptime closes the issue
when the site recovers. Because `skipDeleteIssues: true` is set, even a 2-minute blip
leaves a permanent record in the issue list — that is intentional for trend analysis.

For a professional postmortem, comment on the issue while it is open, then add the
root cause as the final comment before it auto-closes.

---

## 5. Incident response playbook

### 5.1 Confirm it is real (30 seconds)

```powershell
curl.exe -sS -o NUL -w "%{http_code} %{time_total}s`n" https://example.com
curl.exe -sSI https://example.com | Select-Object -First 5
nslookup example.com
```

Compare with a third-party checker (e.g. https://checkhost.net) to rule out a
GitHub-runner networking issue.

### 5.2 Triage by symptom

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `0` / timeout | DNS, host down, firewall, origin crashed | Check registrar DNS, hosting panel, restart PHP/nginx |
| 500 / 502 / 503 | Origin error, PHP fatal, DB down, out of memory | Hosting error log, `wp debug.log`, disk quota |
| 403 | WAF/CDN bot rule blocking `upptime.js.org` | Allowlist the UA in Cloudflare, or add a `headers` entry |
| 404 on the home page | Wrong URL in config, site moved | `curl -I -L` and update `url` |
| 200 but wrong content | Soft failure / maintenance page | Add a body rule (§7) |
| TLS error | Expired or incomplete certificate chain | §6 |
| One site down, others fine | That vhost/host only | Hosting panel for that domain |
| Every site down | Runner or shared DNS/host | Check https://www.githubstatus.com first |

### 5.3 Escalation order

1. Is the domain resolving? (`nslookup`)
2. Is the host reachable? (`curl -I`, hosting panel)
3. Is the app healthy? (error log, database, disk)
4. Is a CDN/WAF in front? (Cloudflare dashboard → analytics → blocked requests)
5. Is the certificate valid? (§6)

### 5.4 Close-out

- Root cause in one sentence on the issue.
- If the fix is permanent, note what changed (config, plugin, DNS, cert).
- If it will recur, add a body rule or a maintenance workflow (§8) so the next
  occurrence is diagnosed faster.

---

## 6. TLS certificate health

`npm run check` reports days-to-expiry for every HTTPS site. Anything under 14 days
is printed in red; under 30 days in yellow. Upptime itself reports a site **down**
when the certificate is invalid, expired, or untrusted.

**Current findings (2026-12-08):**

| Site | Finding | Action |
| --- | --- | --- |
| Adya Group | Certificate expires **2026-12-10** — renewal overdue | `certbot renew --dry-run` on the host, then `systemctl restart nginx` |
| Ashutosh Jha Ortho | Leaf cert sent without the Let's Encrypt `YR1` intermediate (valid to 2027-02-18). Monitor has `__dangerous__disable_verify_peer`, so availability is tracked; `npm run check` still flags it | Serve `fullchain.pem`, not `cert.pem`, in nginx/Apache, then delete that flag |
| Dental Cure Clinic | HTTPS is broken at the origin: handshake presents a self-signed `CN=blocked` cert, then the server aborts every request. Monitor is pointed at `http://` so the live clinic site reports honestly | `certbot --nginx -d dentalcureclinic.skorainfotech.co.uk`, then switch the config back to `https://` |
| Krishi Rasha | 27 days left | Watch it; should renew automatically at 30 days |

> Why the monitor is lenient on two sites: the status page answers "can a patient open
> this website?" — not "does this server satisfy strict TLS validation?". Where the
> content is reachable but the chain is broken, availability wins and the defect is
> tracked here and in `npm run check`. Remove both workarounds once the servers are
> fixed, so the monitor validates TLS again.

### Fix: incomplete chain (nginx)

```nginx
ssl_certificate     /etc/letsencrypt/live/example.com/fullchain.pem;
ssl_certificate_key /etc/letsencrypt/live/example.com/privkey.pem;
```

```bash
sudo nginx -t && sudo systemctl reload nginx
```

Verify the chain is complete:

```powershell
node -e "fetch('https://example.com').then(r=>console.log(r.status)).catch(e=>console.error(e.cause?.code))"
```

`UNABLE_TO_VERIFY_LEAF_SIGNATURE` means the intermediate is still missing.

### Fix: expired certificate

```bash
sudo certbot renew --dry-run     # confirm renewal works
sudo certbot renew               # force it now if the dry run passes
sudo systemctl reload nginx
```

If the dry run fails, the renewal timer is broken — check
`systemctl list-timers | grep certbot` and `/var/log/letsencrypt/letsencrypt.log`.

### Fix: self-signed certificate on a subdomain

```bash
sudo certbot --nginx -d dentalcureclinic.skorainfotech.co.uk
```

If the subdomain is intentionally HTTP-only, change its `url` in `.upptimerc.yml`
to `http://…` so the monitor tracks availability instead of TLS.

---

## 7. Behaviour tuning per site

All optional, all under a single `sites` entry.

```yaml
  - name: Example
    url: https://example.com
    slug: example

    # Treat these status codes as healthy (default: 200–399)
    expectedStatusCodes: [200, 301, 403]

    # Mark degraded above 8 seconds instead of the 60 s default
    maxResponseTime: 8000

    # A 200 page that is actually an error page
    __dangerous__body_down: "Fatal error"
    __dangerous__body_down_if_text_missing: "Book Appointment"

    # Regex variant (JavaScript syntax, no flags)
    __dangerous__body_down_if_regex_missing: "Book\\s+Appointment"

    # Custom icon on the status page
    icon: https://example.com/favicon.png
```

Status code and timeout rules are the ones you will actually need. Body rules are
useful for WordPress sites that return 200 on a fatal error page.

### When Cloudflare blocks the monitor

Upptime sends `User-Agent: upptime.js.org`. If a WAF blocks it, add a browser UA:

```yaml
    headers:
      - "User-Agent: Mozilla/5.0 (compatible; SkoraMonitor/1.0)"
```

Better: allowlist `uptime.js.org` in the Cloudflare WAF so the real UA stays visible.

---

## 8. Scheduled maintenance (no false alarms)

Open a new issue with the **Maintenance Event** template and put the window in the
HTML comment at the top:

```html
<!--
start: 2026-12-10T13:00:00.000Z
end: 2026-12-10T14:00:00.000Z
expectedDown: adya-group, dental-cure
-->
```

Use **slugs**, comma-separated. While the window is open, downtime for those sites
does not open an incident. The issue closes itself when the window ends.

---

## 9. Notifications

Notifications are configured with repository **secrets** (not variables). Telegram is
wired up here; the other channels below are drop-in alternatives.

### Telegram (current setup)

Alerts fire from the Uptime CI run: a site confirmed down opens an issue **and** pings
the chat; recovery closes the issue and pings again.

**Step 1 — create the bot (once).** Message [@BotFather](https://t.me/BotFather) →
`/newbot` → pick a name and a `bot` username → copy the token it prints
(`123456789:AA...`). Treat it like a password.

**Step 2 — open the chat.** Tap the bot link BotFather gave you, press **Start**, and
send it any message. A bot cannot message you first — this step is required.

**Step 3 — find the chat ID.** From the repo root:

```powershell
$env:TELEGRAM_BOT_TOKEN="123456789:AA..."   # paste the BotFather token
npm run notify:find
```

It prints every chat that has messaged the bot:

```
chats that have messaged this bot:
  123456789        Rajat (private)

set $env:TELEGRAM_CHAT_ID="123456789"
```

Group chats show a negative ID (`-100...`). Copy it.

**Step 4 — send a real test alert.**

```powershell
$env:TELEGRAM_CHAT_ID="123456789"
npm run notify:test
```

A message lands in Telegram. The script also checks `.upptimerc.yml` and prints which
of the three secret names are allowlisted. Exit codes: `1` bad token, `2` bad chat ID,
`3` send failed.

**Step 5 — store the same values in GitHub.** Secrets can never be read back, so set
them from the environment variables you just used — the token never touches the repo
or chat history:

```powershell
gh secret set NOTIFICATION_TELEGRAM         --body "true"                        --repo STRK-ND/skora-uptime
gh secret set NOTIFICATION_TELEGRAM_BOT_KEY --body "$env:TELEGRAM_BOT_TOKEN"     --repo STRK-ND/skora-uptime
gh secret set NOTIFICATION_TELEGRAM_CHAT_ID --body "$env:TELEGRAM_CHAT_ID"       --repo STRK-ND/skora-uptime
gh secret list --repo STRK-ND/skora-uptime
```

Clear the variables when done: `Remove-Item Env:TELEGRAM_BOT_TOKEN, Env:TELEGRAM_CHAT_ID`.

**Step 6 — allowlist and push.** The generator only passes secrets named in
`.upptimerc.yml`; anything unlisted silently does not reach the workflow.

```yaml
secrets:
  - NOTIFICATION_TELEGRAM
  - NOTIFICATION_TELEGRAM_BOT_KEY
  - NOTIFICATION_TELEGRAM_CHAT_ID
```

Then `git add .upptimerc.yml && git commit -m "enable telegram alerts" && git push`.
Setup CI regenerates the workflows with those names injected.

**Step 7 — verify end to end.** Trigger a check without waiting for the cron:

```powershell
gh workflow run "Uptime CI" --repo STRK-ND/skora-uptime
gh run watch --repo STRK-ND/skora-uptime
```

Open the run → **Uptime CI** step should show `SECRETS_CONTEXT` containing the three
names. If a site is genuinely down you get a Telegram message in the same run.

### Turning alerts off

Remove the three names from `secrets:` and push, then delete the repository secrets.
Back to the least-privilege default with no notification traffic.

### Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| `Unauthorized` from `getMe` | Token wrong, truncated, or revoked in BotFather | Re-copy the full token, colon included |
| `chat not found` | Nobody pressed Start, or the chat ID is wrong | Repeat steps 2–3 |
| `403 bot was blocked` | You blocked the bot | Unblock in Telegram → send `/start` |
| Script passes, no message on an incident | Names missing from `secrets:` allowlist | Push the allowlist, let Setup CI regenerate |
| Message arrives but no issue opens | `skipDeleteIssues`/assignee unrelated | Check the issue list — Upptime opens issues, Telegram mirrors them |

### Slack

```powershell
gh secret set NOTIFICATION_SLACK --body "true" --repo STRK-ND/skora-uptime
gh secret set NOTIFICATION_SLACK_WEBHOOK_URL --body "https://hooks.slack.com/services/..." --repo STRK-ND/skora-uptime
```

### Discord

```powershell
gh secret set NOTIFICATION_DISCORD_WEBHOOK_URL --body "https://discord.com/api/webhooks/..." --repo STRK-ND/skora-uptime
```

### Email (SMTP)

```powershell
gh secret set NOTIFICATION_EMAIL                 --body "true"                  --repo STRK-ND/skora-uptime
gh secret set NOTIFICATION_EMAIL_FROM            --body "monitor@skorainfotech.co.uk" --repo STRK-ND/skora-uptime
gh secret set NOTIFICATION_EMAIL_TO              --body "you@skorainfotech.co.uk"     --repo STRK-ND/skora-uptime
gh secret set NOTIFICATION_EMAIL_SMTP            --body "true"                  --repo STRK-ND/skora-uptime
gh secret set NOTIFICATION_EMAIL_SMTP_HOST       --body "smtp.zoho.in"          --repo STRK-ND/skora-uptime
gh secret set NOTIFICATION_EMAIL_SMTP_PORT       --body "465"                   --repo STRK-ND/skora-uptime
gh secret set NOTIFICATION_EMAIL_SMTP_USERNAME   --body "monitor@skorainfotech.co.uk" --repo STRK-ND/skora-uptime
gh secret set NOTIFICATION_EMAIL_SMTP_PASSWORD   --body "<app password>"        --repo STRK-ND/skora-uptime
```

Add every name you actually set to the `secrets:` allowlist, then push. Anything not
listed never reaches the workflow — that is the least-privilege default.

### Prove alerting works without taking a real site down

Telegram has a direct path (`npm run notify:test`, step 4 above). For the whole
pipeline — issue → notification → recovery — point one throwaway entry at a host that
cannot resolve, push it to a branch, watch both arrive, then delete the entry.

```yaml
  - name: Alert Test
    url: https://this-host-does-not-exist.invalid
    slug: alert-test
```

Delete it the same way (`npm run remove alert-test`) so it never reaches the status page.

---

## 10. Custom domain for the status page

A stale account-level custom Pages domain was removed on 2026-12-08, so this project
page can now take its own domain. Order matters — do DNS first, or the `github.io`
URL will redirect into a domain that is not live yet.

1. **DNS first** (Hostinger → Domains → `skorainfotech.co.uk` → DNS / Nameservers):

   ```
   Type:  CNAME
   Name:  status
   Value: strk-nd.github.io
   TTL:   3600
   ```

2. Wait for propagation:

   ```powershell
   Resolve-DnsName status.skorainfotech.co.uk
   ```

   You want the GitHub Pages IPs (185.199.108–111.153). Do not continue until this works.

3. `.upptimerc.yml`: replace `baseUrl` with `cname`:

   ```yaml
   status-website:
     cname: status.skorainfotech.co.uk
     # delete baseUrl when cname is set
   ```

4. Push. Setup CI and Static Site CI rebuild the page, and GitHub writes a `CNAME`
   file into `gh-pages`.

5. **Settings → Pages → Custom domain** should already show
   `status.skorainfotech.co.uk`. Wait for the DNS check to pass, then enable
   **Enforce HTTPS**.

Result: `https://status.skorainfotech.co.uk`. Links in `README.md` and
`history/summary.json` switch automatically on the next Summary CI run.

---

## 11. Security and rotation

- `GH_PAT` is currently the `gh` CLI OAuth token (scopes: `repo`, `workflow`) so the
  first deployment could push. Replace it with a fine-grained PAT scoped to this
  repository when convenient — the steps are in §2.3. Rotate every 90 days.
- Never commit tokens. `.gitignore` already excludes `node_modules/`, `reports/`,
  and the generated `site/` folder.
- The repo is public. Site URLs and downtime history are public. Do not add
  internal/private endpoints without moving the repo to private and setting
  `status-website.publish: true` (paid plan required).
- Prefer a GitHub App over a PAT if you want automatic token rotation — see the
  Upptime docs for `GH_APP_ID` + `GH_APP_PRIVATE_KEY`.

---

## 12. Badges for client websites

Add a live uptime badge to any client footer or your own portfolio. Per-site
endpoints are generated automatically:

**Uptime (all time):**

```html
<a href="https://strk-nd.github.io/skora-uptime/history/isosky-eng">
  <img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FSTRK-ND%2Fskora-uptime%2FHEAD%2Fapi%2Fisosky-eng%2Fuptime.json" alt="Uptime">
</a>
```

**Response time:**

```html
<img src="https://img.shields.io/endpoint?url=https%3A%2F%2Fraw.githubusercontent.com%2FSTRK-ND%2Fskora-uptime%2FHEAD%2Fapi%2Fisosky-eng%2Fresponse-time.json" alt="Response time">
```

Swap `isosky-eng` for any slug from `npm run list`. Available JSON files per site:
`uptime.json`, `uptime-day.json`, `uptime-week.json`, `uptime-month.json`,
`uptime-year.json`, plus the `response-time*` equivalents.

---

## 13. Costs and limits

| Item | Cost |
| --- | --- |
| Public repo Actions minutes | Free (unlimited) |
| GitHub Pages | Free |
| Issues | Free |
| Custom domain | DNS only |
| Default schedule | ~3,000 Actions minutes/month |

A 14-site run takes roughly 20–40 seconds. Adding 30 more sites is still inside
the free tier on a public repo. Private repos bill Actions minutes and need a paid
plan for Pages.

---

## 14. Troubleshooting

| Problem | Cause | Fix |
| --- | --- | --- |
| Status page 404 | Pages not enabled, or `baseUrl` ≠ repo name | §2.4; `baseUrl: /skora-uptime` |
| Page loads but CSS/JS 404 | `baseUrl` missing under a project path | Set `baseUrl: /<repo>` |
| Workflows never run | Actions disabled, or PAT expired | Enable Actions; rotate `GH_PAT` |
| Site permanently "down" but opens in a browser | WAF blocks `upptime.js.org`, or a cert-chain issue | §7 / §6 |
| All sites down at once | Runner had no network, or GitHub incident | Check githubstatus.com, re-run Uptime CI |
| Setup CI fails | YAML syntax, duplicate slug, or bad URL | `npm run validate` |
| README table empty | Summary CI never ran after setup | `gh workflow run "Summary CI"` |
| Graphs missing | Graphs CI failed | `gh workflow run "Graphs CI"` |
| `history/<slug>.yml` missing | Setup CI skipped the site | Re-run Setup CI, check Actions log |
| New site not on status page | Refresh workflow did not finish | Check the "Refresh after config change" run, then run Summary CI manually |
| Checks run late | GitHub cron throttling | Expected; 5–15 min drift at peak |

Logs: `gh run list --repo STRK-ND/skora-uptime` then
`gh run view <id> --log --repo STRK-ND/skora-uptime`.

---

## 15. Cheat sheet

```powershell
npm run list                            # every monitored site + slug
npm run add -- "Name" https://url       # add a site
npm run remove -- slug                  # remove a site
npm run validate                        # offline config check (safe in CI)
npm run check                           # live HTTP + TLS check for all sites
npm run verify                          # validate + check
npm run notify:find                     # Telegram chats that messaged the bot
npm run notify:test                     # send a real Telegram test alert

gh workflow run "Setup CI"    --repo STRK-ND/skora-uptime
gh workflow run "Uptime CI"   --repo STRK-ND/skora-uptime
gh workflow run "Summary CI"  --repo STRK-ND/skora-uptime
gh run list --repo STRK-ND/skora-uptime --limit 10
```

**Weekly founder ritual (5 minutes):** open the status page, skim open `status`
issues, run `npm run check` to catch certificate expiry, and add any new client
site the day it launches.
