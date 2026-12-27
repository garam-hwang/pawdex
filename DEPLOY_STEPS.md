# Pawdex — deployment steps (GitHub Pages / Cloudflare Pages)

> **Status: published** at <https://garam-hwang.github.io/pawdex/> (GitHub Pages, branch `main`, folder `/`).
> This folder is the complete site root. The steps below are kept for reproducing the deployment or
> moving it to another host (Cloudflare Pages); publishing anything new is an outside-facing action that
> runs only after the owner approves it.

This folder is the complete site root: `index.html`, `styles.css`, `app.js`, `model.js`, `data/*.json`,
`assets/photos/*.webp`, `.nojekyll`, plus these docs. No build step, no environment variables, no secrets.
Total served payload **1.35 MiB**.

## 0. Sanity check before publishing (locally, 1 minute)

```bash
python3 -m http.server 8080        # from this folder, then open http://localhost:8080
```

* Hero shows 27.99% / ×1.96 / 0.769 / $0 and the banner "Simulated demo".
* RM 100 → "Build my basket" → 5 cards, each with a risk badge, a 5-segment wait bar and
  "… most likely wait · middle 50%: … · 90%: …".
* "Simulate adoption" swaps in the next candidate; "Print / save PDF" gives a one-page statement.
* "Methodology & transparency" → **Wait distribution** shows the survival comparison table.
* DevTools Network tab: every request is same-origin; zero external calls.

The automated browser suite (`app/tests/verification_report.json`, 49/49 checks, 0 console errors) and the
Python↔JS parity report (`app/tests/parity_report.json`, 256 cases, max |Δp| 4.6×10⁻⁸) live with the
project source, not inside this folder.

## Option A — GitHub Pages (recommended: one repo = the site)

1. Create a **public** repository (suggested name `pawdex`). Licence is already `MIT` (`LICENSE`) and the
   data note is `NOTICE.md`.
2. Copy the contents of `deploy/` to the repository root and push:

   ```bash
   cd deploy
   git init -b main
   git add -A
   git commit -m "Pawdex — PetFinder.my AI Fur Good demo (static site)"
   git remote add origin https://github.com/<your-account>/pawdex.git
   git push -u origin main
   ```

3. Repository → **Settings → Pages** → *Build and deployment*: **Deploy from a branch** → Branch `main`,
   folder `/ (root)` → **Save**.
4. Wait 1–2 minutes. The site is at `https://<your-account>.github.io/pawdex/`.
   (`.nojekyll` is included so Pages serves the folder as-is without Jekyll processing.)
5. Every later update: replace changed files in the repo root and push; Pages redeploys automatically.

## Option B — Cloudflare Pages (direct upload, no GitHub needed)

1. Cloudflare dashboard → **Workers & Pages → Create → Pages → Upload assets** (Direct Upload).
2. Project name e.g. `pawdex` → drag the **contents** of `deploy/` (or upload the zip of it) → **Deploy site**.
3. The site is at `https://pawdex.pages.dev` (add a custom domain only if desired; none is needed).
4. For later updates: *Create new deployment* and upload the new `deploy/` the same way.
   (Connecting a GitHub repo instead also works: no build command, output directory `/`.)

## After publishing — 5-minute acceptance checklist

- [ ] Open the URL in a **private/incognito** window (no cache, no login): hero, build, rollover, statement, drawer all render.
- [ ] Same on a phone (≤ 390 px wide): no horizontal scroll, 5 cards visible.
- [ ] Network tab: only same-origin requests (no CDN, no fonts, no analytics).
- [ ] "Methodology & transparency" drawer opens and shows *Wait distribution* with the model comparison table.
- [ ] `…/data/model.json` returns 200 and is ~22 KB with `"format":"pawdex-logistic-v2"`.
- [ ] Simulated-payment badges visible ("Simulated demo", statement stamp "Simulated no real charge").
- [ ] Record the live URL and the date in the project plan; keep the site online through the judging period
      (2027-04-30 expected) — it costs $0.

## Rollback / how to take it down

* GitHub Pages: repository **Settings → Pages → Unpublish site** (or delete the repo).
* Cloudflare Pages: project → **Settings → Delete** (or just stop using the `*.pages.dev` URL).
* Nothing else is shared: no backend, no database, no accounts, no uploaded data.

## What must NOT go into a public repo from this project

`data/` raw Kaggle CSVs and JSONs, `eda/`, `src/`, `plan.md`, `notebook` drafts, any preview screenshots or
test reports inside the served bundle, any credentials. Only what `src/phase4_deploy.py` copies into
`deploy/` is audited to be public-safe (no Korean notes, no internal paths, no emails, no secrets).
