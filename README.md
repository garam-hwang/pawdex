# Pawdex — "Don't pick a pet. Pick an amount."

A **$0, zero-backend static web app** for **PetFinder.my · AI Fur Good** (hackathon demo).
A supporter chooses only a monthly amount (RM 20–500). Pawdex turns it into a *fair-share basket* of the
animals a calibrated model says are most likely to wait 100+ days — **at most 2 per rescuer** — shows a
five-band **wait-time distribution** for each animal, rolls a share over when an animal is adopted, and
issues a monthly impact statement.

> **Simulated demo.** Payments, sponsor matching and payouts are simulated — no money moves, nothing is
> charged, no account or email is collected. State lives only in this browser's `localStorage`.

## What is in this folder

| Path | What it is |
|---|---|
| `index.html`, `styles.css` | Page + design system (responsive to 390 px, print stylesheet for the statement) |
| `model.js` | Pure-JavaScript evaluator, no dependencies (`window.PawdexModel`) |
| `app.js` | Loads the JSON, scores the 56 demo animals **in the browser**, builds the basket, rollover, statement, methodology drawer |
| `data/model.json` | The shipped model: 144-coefficient logistic **p(100+ days)** + four interval-hazard heads (anchored discrete-time hazard) + preprocessing + metrics + parity record (~22 KB) |
| `data/animals.json` | 56 real demo animals (profile, display fields, model inputs) |
| `data/methodology.json` | Every validation number shown in the transparency drawer |
| `data/catalog.json`, `data/photos.json` | Label tables, photo index |
| `assets/photos/*.webp` | 52 demo photos (480×480 WebP q70, 1.16 MB total) — a small subset of the starter data, shown for demonstration only |
| `COST_BUDGET.md` | Measured $0/month budget for 1,000 active users |
| `tests/test_model.js`, `tests/index.html` | Public self-tests for `model.js` (synthetic inputs only; no dependencies) |
| `DEPLOY_STEPS.md` | Exact steps for GitHub Pages or Cloudflare Pages (run only after approval) |
| `LICENSE`, `NOTICE.md` | Code MIT · documentation CC BY 4.0 · data attribution |

No external requests: no CDN, no web fonts, no analytics, no backend. Everything loads from this folder.

## Run it locally

```bash
cd pawdex                        # this repository root
python3 -m http.server 8080      # any static server works
# open http://localhost:8080
```

(`file://` blocks `fetch()` of the JSON data, so a tiny static server is needed.)

## Tests

`tests/test_model.js` checks `model.js` with synthetic inputs only (no private data): finite probabilities in
`[0, 1]`, `breakdown()` identity `p = sigmoid(intercept + Σ terms)`, `explain()` contributions summing to the
logit, monotonic response per coefficient, the five-band survival distribution summing to 1 and anchored to
`predict()`, and safe handling of missing / extreme / non-finite / unknown inputs.

```bash
node tests/test_model.js          # terminal: prints PASS/FAIL per check, exits non-zero on failure
python3 -m http.server 8080       # browser: open http://localhost:8080/tests/
```

## Accessibility

* *Methodology & transparency* is a modal dialog: on open, focus moves to **Close** and Tab / Shift+Tab wrap
  inside the drawer while the rest of the page is `inert`; Escape, the overlay or **Close** all return focus
  to the button that opened it. While closed the drawer is `inert`, so its controls are never in the tab order.
* The preset amount chips expose `aria-pressed`, risk meters and wait-time bars are `role="img"` with text
  labels, and status toasts announce through `role="status"`.

## The model in four lines

1. **Primary score** — full logistic regression (38 numeric features + 18 missing indicators + 11 one-hot
   categoricals = 144 transformed dims, including `log1p(rescuer listing count)`), fitted on all 14,993
   labelled listings. Out-of-fold (`StratifiedGroupKFold(5, seed 42, groups=RescuerID)`):
   **ROC-AUC 0.7695 · PR-AUC 0.5475 · Brier 0.1658 · ECE 0.0204 · log-loss 0.4999**.
2. **Wait-time distribution** — `AdoptionSpeed` is interval-censored (same day / 1–7 / 8–30 / 31–90 /
   100+ days, right-censored). Four logistic hazard heads (same 144-dim design) give the 0–90-day split;
   the 100+ band is fixed to the primary score, so the risk badge and the distribution can never disagree.
   Out-of-fold 5-class log-loss **1.363** (class prior 1.465), RPS 0.146, QWK 0.329; interval means within
   0.2 pp of observed; median band hit 34.5%, middle-50% band interval covers 77.9%.
3. **Fair-share rule** — rank by p(100+), take the highest-risk animals with **≤ 2 per rescuer**.
   Held-out backtest (top 20% = 2,999 animals): **55.79% actual long-wait rate (×1.993)** vs random 28.00%
   and photo-first 19.64% (×0.70). This validates *selection quality*; it is not proof that sponsorship
   shortens a wait.
4. **Everything is auditable in the page** — open *Methodology & transparency*: validation, leakage
   (random vs grouped CV), model ladder, calibration, error segments, backtest, why "gift a name" was
   rejected (within-rescuer OR 0.99, p=0.97), the wait distribution, and the cost table.

**Python ↔ JavaScript parity**: `model.js` reproduces scikit-learn's probabilities on 256 cases
(243 real animals + 13 synthetic edge cases) with max |Δp| = 4.6×10⁻⁸ (tolerance 1×10⁻⁶).

## Data & compliance

* Demo photos and profiles: **PetFinder.my Adoption Prediction starter data via Kaggle** — a small subset,
  shown for demonstration only, with attribution. **Not affiliated with PetFinder.my.** Live PetFinder.my
  is never queried or scraped.
* No dataset or photo download button; no login, no email, no analytics; no personal data.
* Predictions are statistical, not a guarantee. 100+ days is a right-censored lower bound.
* Licence: code **MIT** (see `LICENSE`); documentation **CC BY 4.0**.
