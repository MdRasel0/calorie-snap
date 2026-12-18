# Calorie Snap

Snap a photo of your meal → AI (Gemini, Grok or Claude) identifies each food and estimates calories, protein, carbs and fat → log it and track your daily intake.

- **App:** static site on GitHub Pages (`index.html`, `app.js`), installable on iPhone/Android (Add to Home Screen).
- **API:** Cloudflare Worker (`worker/`) that holds the AI API key and stores your log in Workers KV, so it syncs across devices.

```
iPhone (GitHub Pages)  ──HTTPS + app token──►  Cloudflare Worker  ──►  Gemini / Grok / Claude (vision)
                                                       │
                                                       └──►  Workers KV (meal log, goal)
```

## Features

- Photo → per-item calories and macros, tuned for Bangladeshi / South Asian dishes
- Adjust portions (−/+) before saving
- Daily log with date navigation, goal and macros
- 7 / 30-day trend chart, average, days within goal, logging streak
- Log is saved on the phone first and synced to KV (works offline, syncs later)
- Export / import JSON backup

## Setup

### 1. Cloudflare KV + secrets (one time)

```bash
cd worker
npx wrangler login
npx wrangler kv namespace create LOGS      # copy the id into wrangler.toml
```

Set the `id` in `worker/wrangler.toml`, commit and push.

### 2. GitHub repo secrets

Settings → Secrets and variables → Actions → New repository secret:

| Secret | Value |
|---|---|
| `CLOUDFLARE_API_TOKEN` | Cloudflare → My Profile → API Tokens → template **Edit Cloudflare Workers** |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare dashboard → Workers & Pages → Account ID |
| `AI_API_KEY` | Gemini: https://aistudio.google.com/apikey (free tier) · Grok: https://console.x.ai · Claude: https://console.anthropic.com |
| `APP_TOKEN` | Any long random string, e.g. `openssl rand -hex 24` |

Then Actions → **Deploy API (Cloudflare Worker)** → Run workflow. It prints the Worker URL
(`https://calorie-snap-api.<subdomain>.workers.dev`). Check: `curl <url>/health`.

### 3. GitHub Pages

Settings → Pages → Source: **Deploy from a branch** → `main` / `/ (root)`.
Site: `https://mdrasel0.github.io/calorie-snap/`

### 4. iPhone

1. Open the site in Safari → Share → **Add to Home Screen**.
2. Open the app → Settings → paste the Worker URL and `APP_TOKEN` → Save & sync.

## Config

`worker/wrangler.toml`:

- `ALLOWED_ORIGINS` — sites allowed to call the API (CORS)
- `PROVIDER` — `gemini` (default, has a free tier), `xai` (Grok) or `anthropic` (Claude). `AI_API_KEY` must be a key for that provider.
- `MODEL` — optional override. Defaults: `gemini-3.8-flash`, `grok-4.7`, `claude-sonnet-5-5`

## API

All routes need `Authorization: Bearer <APP_TOKEN>`.

| Method | Path | Body |
|---|---|---|
| POST | `/analyze` | `{ image: base64, mediaType, note }` |
| GET | `/log` | – |
| POST | `/log/entry` | `{ date: "YYYY-MM-DD", entry }` |
| DELETE | `/log/entry` | `{ date, id }` |
| PUT | `/settings` | `{ goal }` |
| PUT | `/log` | full backup `{ goal, days }` (replaces log) |

## Local dev

```bash
cd worker
echo 'AI_API_KEY=your-gemini-key' > .dev.vars
echo 'APP_TOKEN=dev' >> .dev.vars
npx wrangler dev            # API on http://localhost:8787
# in another terminal, from repo root:
python3 -m http.server 8000 # app on http://localhost:8000
```

Add `http://localhost:8000` to `ALLOWED_ORIGINS` while testing.

> AI estimates from photos can be off by 20–30% (oil, sauces, hidden ingredients). Use as a guide.
