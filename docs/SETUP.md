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

## 8. Fantrax (the Hawks' daily lineup from the cloud)

The Hawks' league scores on Fantrax. The cloud jobs (`hawks-daily` at 9 AM and 3 PM Pacific, `hawks-execute` every
15 minutes 9 AM-7 PM) read your roster and set your lineup through Fantrax's own JSON API with **your session cookie**:
no browser runs in the cloud, no password is stored anywhere, and the cookie lives only in Trigger.dev's encrypted
environment. When Fantrax asks for a login (the cookie expired or you signed out), or `FANTRAX_COOKIE` is not set yet,
the jobs stop, raise a `login-required` exception on the site and send an info alert. Refresh (or add) the cookie, then
resolve the exception on the site's Exceptions page: the jobs hold while it is open, and the next run after that reads
Fantrax again. An informational exception (`stale-sources`, box scores a few days behind) holds nothing.

1. **Copy the cookie** (about a minute, Chrome on your PC):
   - Open https://www.fantrax.com/fantasy/league/42tulb4qmo1jpsta/team/roster signed in.
   - Press F12 → **Network** tab → reload the page → click any request to `fxpa/req` → **Headers** → **Request
     Headers** → copy the whole value of the `Cookie:` line (one long `name=value; name=value; ...` string).
   - Do not paste it into a chat. Put it straight into Trigger.dev.
2. **Trigger.dev → your project → Environment variables → Production**: add `FANTRAX_COOKIE` = that string, and
   `NBA_SEASON` = `2027` (2026-27). `FANTRAX_LEAGUE_ID` is optional (defaults to `42tulb4qmo1jpsta`).

   **Or one command on your PC, no DevTools** (`pnpm fantrax:cookie`; the way to refresh it from then on): put two
   lines in the PC's `.env`, `TRIGGER_SECRET_KEY` = the Production secret key (Trigger.dev → project → API keys,
   `tr_prod_...`; a personal access token `tr_pat_...` as `TRIGGER_ACCESS_TOKEN` also works) and `TRIGGER_PROJECT_REF`
   (`proj_...`). Then `pnpm fantrax:cookie` opens a window on your Fantrax roster with its own profile
   (`.fantrax-profile/`, gitignored); sign in there the first time. It proves the cookie with one roster read (the Hawks
   must be your team in Fantrax's answer), writes `FANTRAX_COOKIE` to Production (the next run uses it, no redeploy)
   and, with `DATABASE_URL` in `.env`, resolves the Fantrax sign-in exception. The value is never printed. While that
   profile stays signed in, a refresh needs no typing at all.
3. **Database**: `pnpm db:seed` once more (with `DATABASE_URL` set, or the site's "Set up database" button) applies
   migration `0002` (the `fantrax` platform) and creates the `hawks` league row with `set_lineup: recommend`.
4. **Deploy the worker** (`pnpm --filter @fa/worker deploy`, or the GitHub Action that deploys on merge) so the three
   Hawks schedules exist (`hawks-daily` 9 AM / 3 PM PT, `hawks-execute` every 15 min 9 AM-7 PM PT, `hawks-grade` 6 AM
   PT). Trigger.dev's free plan allows 10 schedules; with these the project uses 5.
5. The ruleset is accepted (Oct 21 2026). The projection it runs on is `fixtures/models/nba-v1.json`
   (`docs/NBA-MODEL.md`); the Home page shows each day's plan (Hawks card) and the Scorecard page the graded days.

What arrives: at 9 AM and 3 PM a push "Hawks YYYY-MM-DD: N moves (+X.X)" with the lineup and Approve / Reject. Approve
runs it within 15 minutes and the row shows `confirmed` on the Activity page only after Fantrax's roster re-read shows
the new slots. Reject cancels it; the next run proposes afresh. The same lineup is one row per day, so the 3 PM run
does not re-alert what the 9 AM run already proposed unless something changed.

Dry run without any of this: `pnpm hawks:today` (a saved roster + the free sources; nothing is posted).

## 7. PC executor (Yahoo moves from your own machine)
Yahoo moves are made by a browser on your PC, signed in as you (your decision, Oct 10). Nothing here is paid.
1. Install Node 22 and pnpm, clone this repo, run `pnpm install`. Without admin rights `corepack enable` fails with
   EPERM on `C:\Program Files\nodejs`; `corepack enable --install-directory "$env:APPDATA\npm"` works instead. Download
   Playwright's Chromium with `pnpm --filter @fa/pc-executor exec playwright install chromium` (only the executor
   depends on Playwright, so `pnpm exec playwright ...` from the root says "Command not found"), or set `CHROME_PATH`
   to your installed Chrome.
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
If Yahoo shows a login or verification prompt, the executor stops and raises a `login-challenge` exception; run `login`
again yourself. `pnpm yahoo:rehearse` exercises the same browser code against a local stand-in, no Yahoo involved.
