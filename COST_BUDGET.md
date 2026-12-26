# Pawdex — $0 static hosting & zero-backend cost budget

**Bottom line: $0.00 per month, at any traffic level the free tiers cover, and $0.00 per inference call.**
There is no server, no database, no paid API, no CDN, no web font and no analytics script. Every byte is
static and every prediction is computed in the visitor's browser.

## 1. Measured bundle (built 2026-12-26, `src/phase4_deploy.py`)

| Item | Bytes | Size |
|---|---:|---:|
| `index.html` | 10,145 | 9.9 KB |
| `styles.css` | 30,411 | 29.7 KB |
| `app.js` | 61,720 | 60.3 KB |
| `model.js` | 8,761 | 8.6 KB |
| **core (HTML+CSS+JS)** | **111,037** | **108.4 KB** |
| `data/model.json` (logistic **+ 4 interval-hazard heads** + preprocessing + metrics) | 22,423 | 21.9 KB |
| `data/animals.json` (56 demo animals) | 77,580 | 75.8 KB |
| `data/methodology.json` | 21,062 | 20.6 KB |
| `data/catalog.json` | 7,678 | 7.5 KB |
| `data/photos.json` | 7,272 | 7.1 KB |
| **data JSON (fetched at start)** | **136,015** | **132.8 KB** |
| `assets/photos/*.webp` — 52 files, 480×480 q70 (avg 22.4 KB) | 1,164,788 | 1,137.5 KB (1.11 MiB) |
| **served bundle total** | **1,411,840** | **1,378.8 KB ≈ 1.35 MiB** |
| docs in this folder (README, COST_BUDGET, DEPLOY_STEPS, LICENSE, NOTICE) + `.nojekyll` | ~15 KB | not loaded by the app |

* **First view ≈ 360 KB**: core 108 KB + the 5 JSON files 133 KB + the ~5 basket photos (~22 KB each).
  The other photos are only fetched when their card appears.
* **Worst case (every photo viewed): 1.35 MiB.**
* `model.json` is **22.4 KB** including the four hazard heads (4 × 144 coefficients) and the preprocessing.
  Inference per animal is a 144-term dot product in JavaScript — microseconds, $0.
* 1,000 active users who each view the whole bundle ≈ **1.35 GB / month** of static bandwidth — inside the
  free-tier allowances of both GitHub Pages and Cloudflare Pages at the time of writing (check each
  provider's current terms; they are not contractual limits here). No egress cost, no compute cost.

## 2. Monthly cost per 1,000 active users

| Line item | Monthly cost | How |
|---|---:|---|
| Hosting | **$0** | static files only — GitHub Pages (public repo) or Cloudflare Pages (direct upload); no build step, no server, no database |
| Model inference | **$0** | the model is a 22.4 KB JSON evaluated in the visitor's browser (`model.js`, no dependencies) |
| API / LLM calls | **$0** | none — zero external requests after load |
| CDN / fonts / analytics | **$0** | none — system font stack, no trackers |
| Domain | **$0** | default `*.github.io/<repo>/` or `*.pages.dev` hostname |
| Payment processing | **$0** (demo) | payments are **simulated**; a real deployment would carry PSP fees, out of scope for this demo |
| **Total** | **$0.00** | **$0.000 per active user** |

## 3. Expected monthly funding vs cost (illustrative assumptions)

Active user = a visitor who picks an amount and views a basket and/or statement.

| Scenario (assumption) | Avg monthly gift | Monthly funding per 1,000 active users | Monthly cost | Cost ratio |
|---|---:|---:|---:|---:|
| 1% convert | RM 10 | **RM 100** | $0 | 0% |
| 3% convert | RM 10 | **RM 300** | $0 | 0% |
| 5% convert | RM 20 | **RM 1,000** | $0 | 0% |

Conversion and gift size are **assumptions, not survey data**. The care-cost planning assumption is
**RM 3.00 per animal-day** (one constant, `CARE_RM_PER_DAY` in `app.js`), used only to translate a share
of the monthly amount into "care-days".

## 4. What is simulated

Payments, sponsor matching and payouts. The UI labels them **Simulated — no real charge**; no account,
email or personal data is collected; state lives only in the browser's `localStorage` (`pawdex-demo-v1`).
