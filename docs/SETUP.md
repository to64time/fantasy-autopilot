# Setup — accounts, secrets and first run

Everything is on a free plan. Nothing here needs a credit card as of Oct 10, 2026 (re-check each sign-up page).
Secrets go into each platform's encrypted environment settings, never into chat, the repo or the database.

## 1. Supabase (database)
1. Create a project (free plan). Copy the **connection string** (Settings → Database → URI, "session" mode).
2. Locally, once: `DATABASE_URL='<uri>' pnpm db:seed` — applies the migrations and creates the HypeSeason league row.
3. Import the latest rosters: `DATABASE_URL='<uri>' pnpm roster:import --file <scrape.txt>` (all 12 teams, from the
   ATMFL scrape) or `--paste my-team.txt --team 6 --week 6` (your own team from a copied Yahoo page).

## 2. Trigger.dev (background jobs)
1. Create a project (free plan: $5 credit/month, 10 schedules). Note the **project ref** (`proj_...`).
2. Environment variables (Project → Environment variables, production):
   - `DATABASE_URL` — the Supabase URI
   - `APPROVAL_SECRET` — 32+ random characters (`openssl rand -hex 32`)
   - `APPROVAL_BASE_URL` — the Vercel site URL, e.g. `https://fantasy-autopilot.vercel.app`
   - `NTFY_TOPIC` — a long random topic name (`openssl rand -hex 16`), the same one you subscribe to on your phone
   - `SLACK_BOT_TOKEN`, `SLACK_CHANNEL` — optional, from step 5
   - `SEASON=2026`, `TZ_LOCAL=America/Los_Angeles`
3. Deploy: `cd apps/worker && TRIGGER_PROJECT_REF=proj_... pnpm deploy` (log in with `pnpm exec trigger login` first).
4. The `daily-planner` schedule (4 AM Pacific) books that day's alert runs. Release 1 modes are in
   `leagues/leagues.json` (`"mode": "observe"` for Week 6; switch to `"recommend"` for Week 7).

## 3. Vercel (website and approval links)
1. Import the GitHub repo. Root directory: `apps/web`. Framework: Next.js. Install command: `pnpm install` (run from the
   repo root — set "Root Directory" to `apps/web` and enable "Include files outside the root directory").
2. Environment variables: `DATABASE_URL`, `APPROVAL_SECRET` (same as Trigger.dev), `SITE_SECRET` (what you type on the
   login page; 20+ random characters), `SLACK_SIGNING_SECRET` (optional).
3. Open the site, sign in with `SITE_SECRET`. Approval links (`/a/<token>`) need no sign-in: they are signed and expire.

## 4. ntfy (phone push)
1. Install the ntfy app (iOS/Android). Subscribe to `https://ntfy.sh/<NTFY_TOPIC>`.
2. Test from a terminal: `curl -d "hello" https://ntfy.sh/<NTFY_TOPIC>`.

## 5. Slack (optional DM with buttons)
1. api.slack.com/apps → Create app from scratch. Add bot scopes `chat:write`, `im:write`. Install to the workspace.
2. Interactivity → on, request URL `https://<vercel-site>/api/slack/interact`. Copy the **signing secret**.
3. `SLACK_BOT_TOKEN` = the bot token (`xoxb-...`), `SLACK_CHANNEL` = your own user id (DM) or a private channel id.

## 6. The Odds API (optional, Week 7+)
Free key at the-odds-api.com (500 credits/month). Set `ODDS_API_KEY` on Trigger.dev. Not used until the market-props
layer is enabled.

## Network note for Claude sessions
The cloud sandbox Claude works in cannot reach `api.sleeper.com`, `api.sleeper.app` or `api.the-odds-api.com`. If you
want Claude to test those sources directly, allow those hosts in the environment's Network access settings; otherwise
they are exercised from Trigger.dev only.

## Local dry runs (no accounts needed)
- `pnpm plan:week --week 6` — the plan from local files (`data/raw/*` downloads + the Week 5 scrape fixture).
- `pnpm backtest` — the model evaluation; `pnpm model:fit` — rebuild the fit artifact.
- `pnpm check` — typecheck + tests, what CI runs.
