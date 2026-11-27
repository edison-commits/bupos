# Kiosk configuration checklist — BUPOS web register

Status: normative checklist for the web-register trial (WEB-4, card t_6c73cab6).
Basis: ADR-0002 rule 5 — *"Local-disk constraint → storage honesty … private-mode and evicted-storage
setups are flagged at session open (rule 1's probe) and kiosk images must run a persistent profile; the
deployment check lands in WEB-4's kiosk config, not in code hope."*

This document is the deployment check. It is **documentation only** — no deploy tooling ships with this
card. Every item is verifiable by hand in under a minute on the target kiosk.

## Why the profile matters (one paragraph)

The register keeps its offline contract in browser storage: the IndexedDB database `basicuniformpos`
(version 2; object stores `pendingTransactions`, `catalog`, `cartDrafts`) holds the sale queue, the catalog
cache and cart drafts, and the device binding lives in `localStorage`. A browser that runs with a fresh or
ephemeral profile — private mode, a profile sweeper, `--incognito`, a tmpfs user-data dir — silently drops
all of it between shifts. The session-open storage probe (`storage-probe.tsx`) makes the degraded cases
visible, but prevention is the kiosk image's job, per the rule: persistent profile or the banner is the
steady state.

## Checklist

| # | Check | How to verify | Why |
|---|-------|---------------|-----|
| 1 | **Persistent browser profile** | Launch with `--user-data-dir=<stateful path>` (or a packaged profile dir on persistent disk). Close the browser, reopen: the register still knows the device (no re-pairing prompt) and `driver: localStorage` still has `pos_device_id`. | Device binding + queue survival across restarts (ADR-0002 §Risks: device loss window). |
| 2 | **Not private / ephemeral** | In the browser, the session-open probe (any authenticated `/register` load) shows status pill `Ready`, and the hidden `#storage-probe-state` tag reads `"state":"ok"` with `idbVersion: 2` and all three stores listed. In private mode the same tag shows the degraded reasons — acceptable only as a flagged, temporary posture, never as the kiosk default. | Private profiles evict storage; ADR-0002 rule 1 + rule 5. |
| 3 | **Persistent storage granted** | DevTools console: `(await navigator.storage.persisted()) === true`. If false, call `await navigator.storage.persist()` once per profile; the probe re-checks at every session open and banners `Persistent storage not granted` while false. | Quota-pressure eviction is the browser analog of the WPF "store not on local disk" failure. |
| 4 | **Auto-relogin posture** | After a kiosk reboot the register lands on the PIN/tap-name screen. Two accepted postures: (a) operator taps in per shift — the default, no configuration; (b) the kiosk wrapper re-opens `<register-url>/register?store=<device token>` on boot, which restores the store roster. The register session cookie (`bupos_r`) lives 1 day by design — **do not** script around the PIN screen with stored credentials; a lost session must always pass through the human-visible login with the `session-ended` notice (WEB-4 behavior). | Session loss/expiry returns to PIN with a notice, never a raw error or a silent auto-session. |
| 5 | **Crash recovery** | Kill the browser mid-shift, relaunch: same profile dir → cart drafts and queued entries still present (`Draft restored` banner / queue count). Chromium flag `--disable-session-crashed-bubble` may be used to keep the kiosk hands-off. | ADR-0002 rule 2/3: durable before ack; the cut windows are WEB-9's matrix, the profile is what makes them survivable. |
| 6 | **Clock + timezone sane** | Kiosk OS clock synced (NTP); the register renders org timezone from the server, so a wrong OS clock shows in the header clock immediately — fix the OS, not the app. | The header clock is an operator instrument; skewed clocks corrupt offline queue timestamps (ADR-0002 §Risks). |
| 7 | **Single kiosk window, no profile multiplexing** | One browser instance per register device. A second instance on the same profile risks IDB upgrade contention (the probe surfaces `blocked by another tab`); the app tolerates it but the kiosk shouldn't cause it. | idb versioned-single-writer posture (ADR-0002 meta-lesson). |

## Reference launch shape (example, not a script)

```text
chromium \
  --user-data-dir=/var/lib/bupos-kiosk/chrome-profile \
  --kiosk --disable-session-crashed-bubble \
  --no-first-run --no-default-browser-check \
  --autoplay-policy=no-user-gesture-required \
  https://<register-host>/register?store=<device token>
```

The wrap-around items (process supervision, watchog restart, OS user) are kiosk-image concerns outside the
web app's contract; what the app requires from them is exactly checklist items 1–7.

## Failure signatures ↔ probe reasons

| Operator sees (banner / pill) | Probe reason | Fix |
|-------------------------------|--------------|-----|
| `IndexedDB is not available in this browser` | No IDB in the runtime | Use a Chromium-family kiosk browser; never shell-embed a webview without storage. |
| `IndexedDB version is N, expected 2` / `object store … missing` | Schema drift / wiped partial profile | Re-provision the profile (fresh `--user-data-dir`), keep checklist 1. |
| `upgrade blocked by another tab` | Two live instances on one profile | Checklist 7. |
| `Persistent storage not granted …` | `persist()` false | Grant once per profile (checklist 3); investigate quota pressure if it regresses. |
| `navigator.storage is unavailable` | Non-secure origin or odd webview | Serve over http(s) from the register host; checklist 1. |
