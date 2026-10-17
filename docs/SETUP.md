# Setup — accounts, secrets and first run

Everything is on a free plan. Nothing here needs a credit card as of Oct 10, 2026 (re-check each sign-up page).
Secrets go into each platform's encrypted environment settings, never into chat, the repo or the database.

## The website from a browser only (no PC, about 30 minutes)
The site runs on Vercel and the jobs on Trigger.dev, so once this is done the site is up whether your PC is on or not.
Two GitHub Actions do the steps that used to need a terminal. Make up the secrets with a password manager's generator
(letters and digits only) and keep them there.
1. **Supabase:** create the project. Use the "Generate a password" button for the database password and save it.
   Then Connect (top of the project) → **Session pooler** → copy the URI and put the password in place of
   `[YOUR-PASSWORD]`. That URI is `DATABASE_URL` everywhere below.
2. **GitHub:** this repo → Settings → Secrets and variables → Actions → New repository secret: `DATABASE_URL`. Then
   Actions → **Set up database** → Run workflow. A green run means the tables, the league and your preferences exist.
3. **Vercel:** §3 below. Note the site's address (`https://<name>.vercel.app`).
4. **Trigger.dev:** §2.1-2.2 below, with `APPROVAL_BASE_URL` = the Vercel address and the same `APPROVAL_SECRET` as
   on Vercel. Then add two more GitHub repo secrets, `TRIGGER_PROJECT_REF` (`proj_...`) and `TRIGGER_ACCESS_TOKEN`
   (Trigger.dev → your profile → Personal Access Tokens → create), and run Actions → **Deploy jobs**.
5. **ntfy:** §4 on the phone.

Sign in on each device once; the sign-in lasts 90 days. On a phone, Share → Add to Home Screen gives it an app icon.
What still needs the PC until the cloud browser is built (`docs/DASHBOARD.md` step 7): reading Yahoo
(`read --week N`) and carrying out the moves you approve (`run`). The first plan needs one read (until then the
pages say "No plan recorded yet"). After that, plans, alerts, approvals and every page work with the PC off, on the
rosters as of the last read.

## 1. Supabase (database)
1. Create a project (free plan). Copy the **connection string** (Settings → Database → URI, "session" mode).
2. Once: GitHub → Actions → **Set up database** → Run workflow (repo secret `DATABASE_URL`), or on a PC
   `DATABASE_URL='<uri>' pnpm db:seed`. Either applies the migrations, creates the HypeSeason league row and writes
   the owner preferences from `leagues/leagues.json` (protected players, hidden pickup positions, trade notes). Re-run it
   after editing those; the automation ladder is left as it is.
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
3. Deploy: GitHub → Actions → **Deploy jobs** → Run workflow (repo secrets `TRIGGER_ACCESS_TOKEN` and
   `TRIGGER_PROJECT_REF`), or on a PC `cd apps/worker && TRIGGER_PROJECT_REF=proj_... pnpm run deploy` (log in with
   `pnpm exec trigger login` first). Plain `pnpm deploy` is pnpm's own command and fails.
4. The deploy bundles the repo files the jobs read (`leagues/**/*.json`, `fixtures/models/*.json`, the player
   crosswalk) through `additionalFiles` in `apps/worker/trigger.config.ts`; the build log lists each copy. At run time
   the jobs find them from the working directory (`/app` in the container, the repo root locally); set `FA_ROOT` only
   if they are somewhere else.
5. The `daily-planner` schedule (4 AM Pacific) books that day's alert runs. The mode is in `leagues/leagues.json`:
   `"recommend"` since Kyle's Oct 14 decision (`"observe"` records only).
   - Lineups and pickups alert with Approve.
   - A late-scratch check alerts only when it finds a new move.
   - Trade responses always come as "(by hand)".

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

## 7. PC executor (Yahoo moves from your own machine)
Yahoo moves are made by a browser on your PC, signed in as you (your decision, Oct 10). Nothing here is paid.
1. Install Node 22 and pnpm, clone this repo, run `pnpm install`. Playwright downloads its own Chromium on first run
   (`pnpm exec playwright install chromium`), or set `CHROME_PATH` to your installed Chrome.
2. Copy `.env.example` to `.env` in the repo root and put `DATABASE_URL` (the Supabase connection string) in it. The file
   is gitignored and stays on the PC; the executor reads it on start (a shell variable of the same name wins).
3. `pnpm --filter @fa/pc-executor start login` — a browser window opens on the league page; sign in to Yahoo once.
   The session lives in `.yahoo-profile/` (gitignored). Never share that folder.
4. `pnpm --filter @fa/pc-executor start read --week <N>` — imports all 12 rosters into the database (replaces the paste).
   N is Yahoo's current week: the week of the next game not yet kicked off (6 until Monday Oct 19's game, 7 from
   Tuesday Oct 20). Never pass `--week` to `run`; the loop takes its week from the latest plan.
5. `pnpm --filter @fa/pc-executor start run --loop 300` — executes moves you approved, every 5 minutes, and stops
   touching Yahoo as soon as an exception is open or the league is paused. Leave it running on game days (Task
   Scheduler or a terminal), or run it once after tapping Approve.
If Yahoo shows a login or verification prompt while reading rosters, the executor raises a `login-challenge` exception
and stops touching Yahoo; a move that meets one before its save fails with nothing posted. Stop the loop (Ctrl+C: the
profile opens in one process only), run `login` and sign in, resolve the exception on the site's Exceptions page, then
start the loop again. Leave the executor's window open while the loop runs: if it is closed, every move fails until the
loop is restarted. `pnpm yahoo:rehearse` exercises the same browser code against a local stand-in, no Yahoo involved.
