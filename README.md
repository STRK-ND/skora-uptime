# [![Skora Infotech](./assets/logo.svg)](https://upptime.js.org) Website Status: <!--live status--> **All systems operational**

<!--start: description-->

Uptime monitor and public status page for every website built and maintained by **Skora Infotech** — powered entirely by GitHub Actions, Issues, and Pages. No server, no subscription.

<!--end: description-->

[![Uptime CI](https://github.com/STRK-ND/skora-uptime/workflows/Uptime%20CI/badge.svg)](https://github.com/STRK-ND/skora-uptime/actions/workflows/uptime.yml)
[![Static Site CI](https://github.com/STRK-ND/skora-uptime/workflows/Static%20Site%20CI/badge.svg)](https://github.com/STRK-ND/skora-uptime/actions/workflows/site.yml)
[![Summary CI](https://github.com/STRK-ND/skora-uptime/workflows/Summary%20CI/badge.svg)](https://github.com/STRK-ND/skora-uptime/actions/workflows/summary.yml)

**Status page:** https://strk-nd.github.io/skora-uptime · **Incidents:** https://github.com/STRK-ND/skora-uptime/issues

## Monitored websites

<!--start: status pages-->
<!--end: status pages-->

## Adding a website

```bash
npm run add -- "Clinic Name" https://newclinic.com
npm run validate
npm run check          # real HTTP + TLS preflight from this machine
git add .upptimerc.yml && git commit -m "Add Clinic Name" && git push
```

The **Setup CI** workflow then creates the history file, graphs, API endpoints, and status-page entry automatically. Full operating guide: [`docs/RUNBOOK.md`](./docs/RUNBOOK.md).

<!--start: docs-->

- Every site is checked every 5 minutes from GitHub Actions.
- Downtime opens a GitHub Issue and closes it automatically on recovery.
- Response times, uptime percentages, and daily incident history are committed to this repository.

<!--end: docs-->

## Repository layout

| Path | What it holds |
| --- | --- |
| `.upptimerc.yml` | **The only file you edit.** Site list + status page config. |
| `history/<slug>.yml` | One line per check — the raw uptime record. |
| `api/<slug>/*.json` | Badge-ready uptime and response-time percentages. |
| `graphs/<slug>/*.png` | Generated response-time charts. |
| `scripts/` | Local tooling: add/remove/validate sites, preflight checks. |
| `docs/RUNBOOK.md` | Operating manual: onboarding, alerts, incidents, domains. |

## License

- Code: [MIT](./LICENSE)
- Powered by: [Upptime](https://github.com/upptime/upptime)
