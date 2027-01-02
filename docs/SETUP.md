# Setup — accounts, secrets and first run

Everything is on a free plan. Nothing here needs a credit card as of Oct 10, 2026 (re-check each sign-up page).
Secrets go into each platform's encrypted environment settings, never into chat, the repo or the database.

## The website from a browser only (no PC, about 30 minutes)
The site runs on Vercel and the jobs on Trigger.dev, so once this is done the site is up whether your PC is on or not.
Two GitHub Actions do the steps that used to need a terminal. Make up the secrets with a password manager's generator
(letters and digits only) and keep them there.
1. **Supabase:** create the project. Use the "Generate a password" button for the database password and save it.
   Then Connect (top of the project) → **Session pooler** → copy the URI and put the password in place of
   `[YOUR-PASSWORD]`. That URI is `DATABASE_URL` everywhere below. The project's API keys are not used anywhere (§1.4).
2. **GitHub:** this repo → Settings → Secrets and variables → Actions → New repository secret: `DATABASE_URL`. Then
   Actions → **Set up database** → Run workflow. A green run means the tables, the league and your preferences exist.
3. **Vercel:** §3 below. Note the site's address (`https://<name>.vercel.app`).
4. **Trigger.dev:** §2.1-2.2 below, with `APPROVAL_BASE_URL` = the Vercel address and the same `APPROVAL_SECRET` as
   on Vercel. Then add two more GitHub repo secrets, `TRIGGER_PROJECT_REF` (`proj_...`) and `TRIGGER_ACCESS_TOKEN`
   (Trigger.dev → your profile → Personal Access Tokens → create), and run Actions → **Deploy jobs**.
5. **ntfy:** §4 on the phone.

Sign in on each device once; the sign-in lasts 90 days. On a phone, Share → Add to Home Screen gives it an app icon.
What still needs the PC until the cloud browser is switched on (§9): reading Yahoo (`read --week N`) and carrying
out the moves you approve (`run`). The first plan needs one read (until then the pages say "No plan recorded yet").
After that, plans, alerts, approvals and every page work with the PC off, on the rosters as of the last read.

## 1. Supabase (database)
1. Create a project (free plan). Copy the **connection string** (Settings → Database → URI, "session" mode).
2. Once: GitHub → Actions → **Set up database** → Run workflow (repo secret `DATABASE_URL`), or on a PC
   `DATABASE_URL='<uri>' pnpm db:seed`. Either applies the migrations, creates the HypeSeason league row and writes
   the owner preferences from `leagues/leagues.json` (protected players, hidden pickup positions, trade notes). Re-run it
   after editing those; the automation ladder is left as it is. It also writes the **league registry** the jobs and the
   site read (mode, team number, ruleset, team names, schedule, waiver alert): the file wins for everything the site
   cannot edit, while team names and the waiver alert changed on the site are kept, unless you tick
   `registry_from_file` (`pnpm db:seed --registry-from-file`). Until it has run once, the jobs fall back to the file.
3. Import the latest rosters: `DATABASE_URL='<uri>' pnpm roster:import --file <scrape.txt>` (all 12 teams, from the
   ATMFL scrape) or `--paste my-team.txt --team 6 --week 6` (your own team from a copied Yahoo page).
4. **Row-level security is on; the API keys are unused.** Supabase also serves the `public` tables through its Data
   API to anyone holding the project's anon (publishable) key, which it treats as public. Every table has row-level
   security on with no policies (migration `0003_enable_row_level_security`), so that key reads and writes nothing.
   The site, the jobs and the PC executor connect only with `DATABASE_URL`, as the tables' owner, which RLS does not
   restrict. Nothing here uses the anon key or the service_role (secret) key: don't copy either into Vercel,
   Trigger.dev or `.env`. The Security Advisor's "RLS enabled, no policy" notes are expected; don't add policies.
   A database set up before Oct 17, 2026 gets RLS the next time Set up database runs.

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
   `TRIGGER_PROJECT_REF`; after the first time it also starts by itself on each merge to `main` that changes the jobs,
   Dec 27 2026, `docs/RULES-IN-DETAIL.md` → Commands → Actions minutes), or on a PC `cd apps/worker && TRIGGER_PROJECT_REF=proj_... pnpm run deploy` (log in with
   `pnpm exec trigger login` first). Plain `pnpm deploy` is pnpm's own command and fails. Without the variable the
   deploy stops with "Project not found: proj_fantasy_autopilot"; no file on Kyle's PC holds the ID, and the logged-in
   CLI lists it (`pnpm exec trigger projects list` in `apps/worker`, one project): set it for that shell only (Dec 22
   2026).
4. The deploy bundles the repo files the jobs read (`leagues/**/*.json`, `fixtures/models/*.json`, the player
   crosswalk, the seeds, the drafts) through our own `repoFiles` extension (`apps/worker/src/lib/repo-files.ts`, in
   `trigger.config.ts`); the build log says "[repo-files] copied N files into the bundle", and the build fails if a group
   copies nothing. Trigger.dev's `additionalFiles` was dropped on Nov 30 2026: from Windows it put every file outside the
   bundle (deploy `20261130.1`, rolled back). At run time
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

## 4. ntfy (phone push) — off since Nov 13 2026
**Off** (Kyle, Nov 13 2026: "Turn ntfy off now"): from Nov 6 to Nov 12 ntfy.sh refused every push the jobs sent
(`429 daily message quota reached`, the shared-address quota below) while the Slack DM (§5) delivered all of them.
The jobs and the PC send to ntfy only when `NTFY_ON=1` is set (Trigger.dev's env vars, or the PC's `.env`) with
`NTFY_TOPIC`; leave `NTFY_TOPIC` where it is. To use it again:
1. Install the ntfy app (iOS/Android). Subscribe to `https://ntfy.sh/<NTFY_TOPIC>`.
2. Test from a terminal: `curl -d "hello" https://ntfy.sh/<NTFY_TOPIC>`.

The jobs publish without an account, and ntfy.sh counts anonymous senders by IP address: 250 messages a day, reset at
midnight UTC (ntfy's docs and `visitor/key.go`; a free account is still counted by IP, only a paid tier by account).
Trigger.dev's servers share their addresses with its other customers, so the quota can run out without this project
sending much (Oct 29 2026, 3:45 PM PT: `ntfy 429 ... daily message quota reached`). §5 is the second channel for that.

## 5. Slack (DMs with buttons: the push channel, with the app's own of §14)
Every push goes to this Slack DM and to the app's phones (§14), and to ntfy only with `NTFY_ON` (§4), each tried on
its own: one refusing never stops another (`@fa/notify` `sendPush`, the worker's `lib/push.ts`, Kyle Oct 29 2026; ntfy
off since Nov 13 2026). One bot covers every league, now and
later. Use a Slack workspace of your own (a free one with just you in it), not the league's: nothing is installed in
the league's workspace, so no admin or commissioner is involved. Lineup, pickup, trade and Hawks moves carry Approve /
Reject (or Done / Skip) buttons; the scorecard, trade ideas, role changes, scan findings and warnings come as plain DMs.
1. A workspace of your own (slack.com → create a workspace, free) if you have none.
2. api.slack.com/apps → Create app from scratch in that workspace. Add bot scopes `chat:write`, `im:write`. Install
   to the workspace.
3. Interactivity → on, request URL `https://<vercel-site>/api/slack/interact`. Copy the **signing secret**.
4. Trigger.dev (Production): `SLACK_BOT_TOKEN` = the bot token (`xoxb-...`), `SLACK_CHANNEL` = your own member id in
   that workspace (your profile → ⋮ → Copy member ID) for a DM, or a private channel id. Both must be set; with one
   missing the jobs push to ntfy only. Then Actions → **Deploy jobs**.
5. Vercel: `SLACK_SIGNING_SECRET` = the signing secret (with `APPROVAL_SECRET`, already set), then redeploy the site so
   a button tap is accepted (`apps/web/app/api/slack/interact/route.ts`, actor `kyle:slack`). Also `SLACK_CHANNEL`, the
   same member id as on Trigger.dev: a tap is then taken only from that member (audit #12, Nov 30 2026; without it every
   signed tap is taken, which is safe while the alerts go only to his DM).
6. Test any time: Trigger.dev → Tasks → **push-test** → Test (empty payload). One ntfy message and one DM with a "Test
   the button" button; the run's output lists the channels that delivered. A tap that shows no warning in Slack means
   the signing secret matches (the route answers "Link malformed" and touches nothing; `apps/worker/src/lib/push-test.ts`).

## 6. The Odds API (optional, Week 7+)
Free key at the-odds-api.com (500 credits/month). Set `ODDS_API_KEY` on Trigger.dev. Not used until the market-props
layer is enabled.

## 11. The league's Slack (league talk, the Hawks)

The Dynasty Association talks on Slack (Kyle, Oct 28 2026: "all channels and chats with other team owners", read and
draft; `docs/SLACK-INTEL.md`). The `hawks-slack` schedule reads it every hour, 6 AM-11 PM Pacific, with **your own user
token** (read scopes only), straight from Trigger.dev (Slack's API with its own token is not a scrape; no Browserless).
Nothing is ever posted: the token cannot write.

1. **Create the app** at api.slack.com/apps → Create New App → From scratch; name it (say "Hawks front office"), pick
   the workspace **The Dynasty Association**. If the workspace does not let members install apps, the request goes to
   its admin (Memphis, the commissioner) to approve once; say it reads only.
2. **OAuth & Permissions → User Token Scopes**: add `search:read`, `channels:read`, `groups:read`, `im:read`,
   `mpim:read`, `users:read`. No bot scopes, nothing with `write` or `history`.
3. **Install to Workspace**, allow, and copy the **User OAuth Token** (`xoxp-…`). Do not paste it into a chat.
4. **Trigger.dev → your project → Environment variables → Production**: add `SLACK_USER_TOKEN` = that token.
5. **Deploy the worker** so the `hawks-slack` schedule exists (7 of the free plan's 10 schedules). The first run
   backfills 90 days and pushes nothing; the League tab's "League talk" appears after it.

If Slack refuses the token later (revoked, or a scope missing), the hour's read stops, a **non-blocking**
`slack-login-required` exception plus one push say so, and the next good read resolves it; lineups are not affected.

## Network note for Claude sessions
The cloud sandbox Claude works in cannot reach `api.sleeper.com`, `api.sleeper.app` or `api.the-odds-api.com`. If you
want Claude to test those sources directly, allow those hosts in the environment's Network access settings; otherwise
they are exercised from Trigger.dev only.

## Local dry runs (no accounts needed)
- `pnpm plan:week --week 6` — the plan from local files (`data/raw/*` downloads + the Week 5 scrape fixture).
- `pnpm backtest` — the model evaluation; `pnpm model:fit` — rebuild the fit artifact.
- `pnpm check` — typecheck, lint and tests; CI (on every pull request while the repo is public) runs the typecheck and tests.

## 8. Fantrax (the Hawks' daily lineup from the cloud)

The Hawks' league scores on Fantrax. The cloud jobs (`hawks-daily` at 9 AM and 3 PM Pacific, booked each morning by
`daily-planner` as delayed runs because a free-plan schedule fires up to an hour after its time; `hawks-execute` every
15 minutes 9 AM-7 PM, at a fixed offset Trigger.dev picks, :10/:25/:40/:55 since Oct 22) read your roster and set your lineup through Fantrax's own JSON API with **your session cookie**,
and every one of those requests is made by a **Browserless** browser, never by Trigger.dev itself: Trigger.dev's docs
prohibit direct scraping of other companies' sites from its cloud (accounts are suspended) and require a proxy, the
same rule that put the Yahoo browser there (§9). No password is stored anywhere; the cookie lives in Trigger.dev's
encrypted environment and travels to Browserless for each run. `hawks-daily` makes all its Fantrax reads in one short
connection; `hawks-execute` opens one only when a lineup you approved is waiting, so the free plan's units go a long
way. When Fantrax asks for a login (the cookie expired or you signed out), or `FANTRAX_COOKIE` is not set yet, the
jobs stop, raise a `login-required` exception on the site and send an info alert (no `BROWSERLESS_TOKEN`:
`setup-required`, same handling). If Browserless itself is down, the plan run is skipped with a non-blocking
`browser-unavailable` note and an approved lineup simply waits for the next 15-minute run; nothing was sent either way. Refresh (or add) the cookie, then
resolve the exception on the site's Exceptions page: the jobs hold while it is open, and the next run after that reads
Fantrax again. An informational exception (`stale-sources`, box scores a few days behind) holds nothing.

1. **Copy the cookie** (about a minute, Chrome on your PC):
   - Open https://www.fantrax.com/fantasy/league/42tulb4qmo1jpsta/team/roster signed in.
   - Press F12 → **Network** tab → reload the page → click any request to `fxpa/req` → **Headers** → **Request
     Headers** → copy the whole value of the `Cookie:` line (one long `name=value; name=value; ...` string).
   - Do not paste it into a chat. Put it straight into Trigger.dev.
2. **Trigger.dev → your project → Environment variables → Production**: add `FANTRAX_COOKIE` = that string, and
   `NBA_SEASON` = `2027` (2026-27; set Oct 22). `FANTRAX_LEAGUE_ID` is optional (defaults to `42tulb4qmo1jpsta`).
   **Also `BROWSERLESS_TOKEN`**: sign up for Browserless's free plan (§9 step 2; one token serves the Hawks and Yahoo)
   and paste its API token. Optional: `FANTRAX_USER_AGENT` = your Chrome's user agent (chrome://version → User Agent;
   not a secret), so Fantrax sees the same browser the cookie came from; `BROWSERLESS_URL` as in §9.
3. **Database**: `pnpm db:seed` once more (with `DATABASE_URL` set, or the site's "Set up database" button) applies
   migration `0002` (the `fantrax` platform) and creates the `hawks` league row with `set_lineup: recommend`.
4. **Deploy the worker** (`pnpm --filter @fa/worker deploy`, or the GitHub Action that deploys on merge) so the three
   Hawks schedules exist (`hawks-daily` 9 AM / 3 PM PT, `hawks-execute` every 15 min 9 AM-7 PM PT, `hawks-grade` 6 AM
   PT). Trigger.dev's free plan allows 10 schedules; with these the project uses 5.
5. The ruleset is accepted (Oct 21 2026). The projection it runs on is `fixtures/models/nba-v1.json`
   (`docs/NBA-MODEL.md`); the Home page shows each day's plan (Hawks card) and the Scorecard page the graded days.

What arrives (since Oct 24 the Hawks' `set_lineup` is `auto`, Kyle's choice): at 9 AM, 3 PM and 30 minutes before
his first tip-off (unless that is within 15 minutes of 9 or 3), when the plan moves
anyone, the lineup is saved with no alert first, and one push "Hawks YYYY-MM-DD: lineup changed (+X.X)" lists the moves
Fantrax confirmed, then the plan's text. The best lineup wins even over changes made by hand that day. Set the level
back to `recommend` in `leagues/leagues.json` (then Set up database) to get the Approve alert below again.

At `recommend`: at 9 AM and 3 PM a push "Hawks YYYY-MM-DD: N moves (+X.X)" with the lineup and Approve / Reject. Approve
starts `hawks-execute-now` at once (the alert stored a single-use Trigger.dev trigger token for it, `executor_wakeups`;
nothing to set up), so the lineup is saved within about a minute, and a second push says "Hawks: lineup saved" (or why
not). Without the token the quarter-hour `hawks-execute` pass runs it. The row shows `confirmed` on the Activity page only
after Fantrax's roster re-read shows the new slots. Reject cancels it; the next run proposes afresh. The same lineup is one row per day, so the 3 PM run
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
   For the pushes after each save (Oct 29 2026: "Saved on Yahoo: lineup", or that a save could not be confirmed or a
   move was not made; no push means it was not saved), add `NTFY_TOPIC` (the same topic as on Trigger.dev) and, for
   the Slack DM too, `SLACK_BOT_TOKEN` and `SLACK_CHANNEL` (the same values as on Trigger.dev). They go out from the
   PC's own address, so ntfy.sh's per-IP quota is not the one Trigger.dev's servers share (§4). Since Nov 13 2026 the PC
   pushes to Slack only (ntfy too with `NTFY_ON=1`); without the Slack pair the loop prints that once and saves as
   before.
3. `pnpm --filter @fa/pc-executor start login` — a browser window opens on the league page; sign in to Yahoo once.
   The session lives in `.yahoo-profile/` (gitignored). Never share that folder.
4. `pnpm --filter @fa/pc-executor start read --week <N>` — imports all 12 rosters into the database (replaces the paste).
   N is Yahoo's current week: the week of the next game not yet kicked off (6 until Monday Oct 19's game, 7 from
   Tuesday Oct 20). Never pass `--week` to `run`; the loop takes its week from the latest plan.
5. `pnpm --filter @fa/pc-executor start run --loop 300` — executes moves you approved, every 5 minutes, and stops
   touching Yahoo as soon as an exception is open or the league is paused. Leave it running on game days (Task
   Scheduler or a terminal), or run it once after tapping Approve.
**Updating the PC: `apps\pc-executor\restart-loop.cmd`** (audit R-06, Dec 22 2026). Double-click it (or run it in a
terminal) after a merge that changes the executor: it stops the loop, refuses to go on if tracked files have local
changes, switches to `main`, fast-forwards it, installs the packages, prints the commit it will run and starts the loop
through the Windows task "Fantasy Autopilot - Yahoo executor loop" (the one launcher; without that task it runs the
loop in its own window and restarts it after an exit, five times at most). Every stop says why and that the loop is not
running. The loop records the commit it runs (the site's System page shows it), and the watchdog pushes once when that
code is behind `main` or when the loop has been quiet for three hours on a game day. The older, untracked
`restart-loop.cmd` in the repo's root can be deleted.

**One command at a time.** The browser profile can be open in only one process, so stop a running loop (Ctrl+C) before
`login`, `read`, `run` or `export-session`, and start it again after. A second command that meets the open profile stops
before any move ("the Yahoo profile is open in another executor command or login window") and leaves your approved
moves approved.

If Yahoo shows a login or verification prompt, the executor stops and raises a `login-challenge` exception, which
pauses every move and the plan alerts. Ctrl+C the loop, run `login` and sign in: once your team page loads signed in,
`login` clears that exception (as `export-session` does). Start the loop again; a move that met the prompt before
anything was saved runs on its first pass. If Yahoo shows an error page instead of a page a move needs (a 5xx, a
block or rate-limit page, "Something went wrong"), or something unexpected goes wrong before anything is saved, that
move waits, still approved (the loop prints `held`), and is tried again 10 minutes later at the earliest; your other
approved moves go ahead, the ones never tried first. A move held three times over an hour fails, with nothing posted,
and shows on the site's Activity page: make it by hand if you still want it. Any
other error status (a 404, a 400) means the address or request is wrong, and that move fails at once. A loop pass that
fails outright (the database or the network gone for a moment), the first one included, is logged and tried again on
the next interval; a setup problem (no `DATABASE_URL`, the league not seeded, a migration not run) stops the loop.
Stopping the executor mid-pass is fine: the next start on this PC takes over the lease the stopped run left behind.
Closing the browser window or the executor's tab between moves is fine too, and so is a tab that crashed ("Aw, Snap!"):
the next pass opens a new one (never one of your own tabs). Closing it in the middle of a save leaves an
`unverified-write` exception (check the team page, then resolve it on the site). Closing the `login` window ends
`login`. After pulling code that adds a database migration, re-run the seed (§1.2) before the
executor: it stops with "the database is missing the executor tables" until then. `pnpm yahoo:rehearse` exercises the
same browser code against a local stand-in, no Yahoo involved.

## 9. Cloud browser on Yahoo (works with the PC off; off until you switch it on)
Your decision, Oct 17: the Yahoo browser runs on Trigger.dev through Browserless. Trigger.dev's terms forbid browsing
other companies' sites from its own servers without a proxy (accounts are suspended), so the browser itself runs at
Browserless (free plan) and the Trigger.dev job only drives it. Same ledger, ladder, guardrails and re-read as the PC;
the two never act at once (the executor lease). Your Yahoo cookies travel to Browserless for each pass; no password
does. A sign-in page, CAPTCHA or 2FA stops it and pushes to your phone.
1. **Database:** run GitHub → Actions → **Set up database** once after this change is merged (it adds the lease and
   session tables and turns on row-level security, §1.4). Do it before the PC executor's next run: the new executor
   stops with "the database is missing the executor tables" until then.
2. **Browserless:** sign up for the free plan at browserless.io (re-check that it needs no card) and copy the API token.
3. **A session key:** 32+ letters and digits from your password manager. The same value goes in two places: the PC's
   `.env` as `YAHOO_SESSION_KEY=...`, and Trigger.dev's environment.
4. **Trigger.dev environment variables:** `BROWSERLESS_TOKEN`, `YAHOO_SESSION_KEY`, `YAHOO_CLOUD=read`. Optional:
   `BROWSERLESS_URL` (default `wss://production-sfo.browserless.io`, the US West region). Then Actions → **Deploy jobs**.
5. **On the PC** (stop a running `run --loop` first with Ctrl+C; the profile can't be open twice):
   `pnpm --filter @fa/pc-executor start export-session`. It checks that your team page loads signed in, keeps Yahoo's
   cookies and the fantasy pages' storage (Yahoo Mail's own cookies and storage stay on the PC), seals them with the key
   and stores them. It prints how many cookies it exported. The exported sign-in cookies are your Yahoo account's, so
   they open every Yahoo service, Mail included: keep the session key as safe as a password.
6. **Probe:** Trigger.dev → Tasks → `yahoo-cloud` → Test, payload
   `{"leagueId":"hypeseason","mode":"probe","reason":"first check"}`. The run's result says:
   - `signed-in`: Yahoo showed your team page to the cloud browser. Go on to step 7.
   - `login-page`: Yahoo did not accept the session from Browserless's address. Cloud passes stop by themselves; set
     `YAHOO_CLOUD=off` and stay on the PC, or try step 5 again another day.
   - `page-error`: Yahoo answered with something else (a block or error page); the detail shows its status. Same as
     above.
   - `bad-key` or `browser-unavailable`: the key differs from the PC's, or the Browserless token or service is the
     problem.
7. **The ramp:**
   - `YAHOO_CLOUD=read`: the daily planner books a roster read 15 minutes before each plan run. The PC still makes
     the moves.
   - `YAHOO_CLOUD=run`: also the moves you approve. A check every 10 minutes starts a run when an approved move is
     waiting (not paused, no open exception).
   - `YAHOO_CLOUD=off` (or unset) stops it all.

   The PC loop can keep running as the backup: whichever executor holds the lease acts, the other waits.

The site's **System** page shows the cloud browser's last check (and what to do about it), when you last exported the
session, and which executor is working on Yahoo right now; the **Activity** page shows each move's latest note (why it
failed, or that it is held).

**When something goes wrong** you get one push, not one per pass (a push the phone service refuses or does not answer
within 10 seconds is tried three times, then written to the run's log on Trigger.dev):
- **Yahoo asks the cloud to sign in** (on any page of a pass, even the re-read after a save): cloud passes stop until
  you export again, and that pass's cookies are not kept. This prompt does not stop your PC executor or the alerts; it
  does not open the sign-in exception that stops them. To restart the cloud: Ctrl+C the PC loop, `export-session` (run
  `login` first if it says you are signed out), start the loop again.
- **Browserless unreachable, or a key that does not open the session:** the pass stops before its next move. Approved
  moves not saved yet stay approved (nothing was posted), so the PC can run them.
- **A page Yahoo will not show** (a block, rate-limit or server error page, an error page instead of the team page, a
  load over 15 seconds), or an unexpected error before anything was saved: the move that needed it waits, still
  approved, and is tried again 10 minutes later at the earliest; the other approved moves go ahead (moves never tried
  go first), unless two moves in a row met such a page (then the rest wait for the next pass). A move held three times
  over an hour fails with nothing posted. Any other error status (a 404, a 400) means the address or request is wrong:
  that move fails at once.
- **An approved move that fails with nothing sent** (a held move ran out of tries, a wrong address, the lineup no longer
  legal, the player gone): one push, "an approved move was not made". Make it by hand if you still want it.
- **A connection that drops just before a save:** the save is never sent; the move stays approved.
- **After Browserless was unreachable or the key did not open the session,** the 10-minute check waits 30 minutes
  before trying again. Page errors are paced per move instead: a held move is retried no sooner than 10 minutes later,
  and a move never tried starts at the next check. Booked reads try again on their own schedule.
- **A save the re-read cannot confirm** (Yahoo took the post, then showed an error or sign-in page, or anything
  unexpected stopped the move after the save): the move is marked failed with an `unverified-write` exception, never
  retried, and you get a push at once (before the pass re-reads the rosters), however the pass ended. That exception pauses every move and the alerts, the PC's included, until you check the team page on Yahoo
  and resolve it on the site.
- **A long run:** a cloud run starts no move in the last 3 of its 10 minutes, and sends no save in the last 2¼
  (Trigger.dev stops it at 10); the moves left wait, still approved, for the next check.

Cost: a pass opens a Browserless connection for each 20 seconds of reading (about 13 seconds inside a move, so a save
always has 30 seconds left before the provider's 60-second limit) and a fresh one for each move; most connections cost
one of the free plan's 1,000 monthly units. A normal week (reads before each plan run, a few moves and the re-read
after each) comes to roughly 40-70 units, so about 150-300 a month. A move Yahoo keeps refusing pages to costs a
handful of tries (about a unit each) before it fails after an hour; if Yahoo refuses the cloud every page, each
approved move costs that much and then fails, so set `YAHOO_CLOUD=off` if it lasts. If the units run out, cloud passes report `browser-unavailable` (one push) and the PC
loop carries on. The Trigger.dev side is under $0.50 a month.

## 10. FODS salaries (the Hawks' cap sheet and trade checks)

The Hawks' salaries are on FODS (frontofficedynastysports.com), not Fantrax (Kyle, Oct 27 2026: "FODS, read in the
cloud"). `hawks-cap` reads them every night at 10:40 PM Pacific (a schedule, so up to an hour later on the free plan),
and the site's **Read from FODS now** button (Cap page) reads them on demand: your My Team page (payroll, space to each
line, billing, MLE/BAE, 5-year salaries, picks) and the league's Rosters page (every franchise's payroll and this
season's salaries, checked on the real page of Oct 30 2026; the page itself is archived when a read does not check
out, and once a week). Once a month the same read also loads every team's cap table (contract years, options,
qualifying offers, cap holds; about 3-4 Browserless units, the pages kept raw until their reader is checked). Like
Fantrax, every page load runs in a **Browserless** browser holding **your FODS session cookie**, never from
Trigger.dev itself, and it only reads: the cloud FODS browser refuses every POST. About one Browserless unit a night.

1. **Your FODS login (since Nov 21 2026; Kyle: "Store my login")**: **Trigger.dev → your project → Environment
   variables → Production**: add `FODS_USERNAME` (what you type on FODS's sign-in page) and `FODS_PASSWORD`. Type them
   in yourself, never into a chat; a password used only for FODS is best. When FODS asks for a sign-in, the cloud
   browser fills FODS's own form once per run; a refused login, a CAPTCHA or a 2-step code stops the read and pushes
   to you (`BROWSERLESS_TOKEN` and the optional `FANTRAX_USER_AGENT` from §8 serve FODS too). Then **Deploy jobs**.
2. **Or a cookie** (the way before; it lasts about a day): Chrome on your PC, signed in to FODS, open
   https://frontofficedynastysports.com/nba/my-team, F12 → **Network** → reload → the `my-team` request → **Request
   Headers** → copy the whole `Cookie:` value into `FODS_COOKIE` on Trigger.dev (Production). Never into a chat. When
   both are set, the cookie is tried first and the login takes over once FODS asks for a sign-in.
3. **Database**: Set up database once (migration `0007`: `read_requests` and `task_tokens`, row-level security on).
4. **Deploy the worker** so `hawks-read` and the `hawks-cap` schedule exist (the project then uses 6 of the free
   plan's 10 schedules; 7 with §11's `hawks-slack`).

When FODS asks for a sign-in that the stored login cannot give (no login set, the password refused, a CAPTCHA, a
2-step code), the read stops, the request on the site says why, and a **non-blocking** `fods-login-required` exception
plus one push tell you: the Hawks' lineups never stop for it. Fix the login (or refresh `FODS_COOKIE`); the next read
that gets in closes the exception by itself.

**Reading a trade partner** (Trades page): the **Read <team> from Fantrax** button records the request and starts
`hawks-read` at once with a start token the Hawks runs keep in `task_tokens` (it can start that one task and nothing
else; minted by `hawks-daily` and `hawks-cap`, valid 26 hours). Without a token, or if the start fails, the next
quarter-hour `hawks-execute` pass (9 AM-7 PM Pacific) starts it. The read uses `FANTRAX_COOKIE` (§8), about one
Browserless unit, and stores the team's roster and rest-of-season values for the grade.

## 13. The lock check (NFL; Oct 29 2026; the final check and the PC-loop warning Nov 22 2026)
Nothing to set up. The daily planner books one `lineup-lock-check` run 30 minutes before each kickoff slot it booked a
T-90 for (delayed runs, no schedule). It looks at the lineup move that slot's T-90 plan recorded and pushes, with
priority, unless it is saved: still waiting for your Approve (fresh Approve / Reject buttons, good until the lock),
approved but not saved yet (when the executor last ran), failed (make it by hand), no plan ran at all, or an open
exception holds the league. Saved, rejected, paused or nothing to change: no push. A run that open exceptions hold
pushes too ("... held, nothing proposed"), and an `alert-failed` exception never holds a league (`@fa/db`
`NEVER_BLOCKS`).

## 12. Custom scans (NFL; Oct 29 2026)
Nothing to paste. Two runs, in this order, when the release with the scans goes live:
1. GitHub → Actions → **Set up database** (applies migration 0008: the `scans` and `scan_hits` tables). Until it runs,
   the Settings page's Scans section says so and the to-do shows no scan lines.
2. **Deploy jobs** (adds the `scans-dispatch` schedule: 8 of the free plan's 10).

Then add scans on the league's Settings page → Scans. A scan runs within 15 minutes of its time; what it finds is
pushed once and stays on the to-do until you clear it. The Settings page shows each scan's next time and its last run.

## 14. The app on your iPhone (notifications step 2; Nov 5 2026)
The site as a home-screen app with its own notifications, beside Slack (`docs/NOTIFICATIONS-APP.md`). $0: no App
Store, no Apple Developer account. Until a phone signs up, nothing changes and Slack and ntfy ring as before.
1. **The keys: nothing to do** (since Nov 21 2026). The site and the worker derive the same pair from APPROVAL_SECRET,
   which both already have (`@fa/notify` `vapidFromSecret`). Changing APPROVAL_SECRET changes the pair: every phone then
   signs up again (step 3). To use a pair of your own instead, run `pnpm vapid:keys` on your PC and set
   `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` on both Trigger.dev and Vercel (Production), then Deploy jobs and a Vercel
   redeploy; setting them on one side only breaks the pushes.
2. **The database:** GitHub → Actions → **Set up database** (migration 0010: the `push_subscriptions` table).
3. **On the iPhone (iOS 16.4 or later):** open the site in Safari, Share → **Add to Home Screen** ("Autopilot"), open
   it from the new icon, sign in once (the app keeps its own sign-in, 90 days), Inbox → **Phone notifications** →
   **Turn on notifications on this iPhone** → Allow. Then **Send a test**.
The page lists each phone with when its last push arrived; a phone the push service drops is turned off by itself, and
turning notifications on again signs it back up. The PC executor's own "Saved on Yahoo" pushes still go to Slack and
ntfy only (its `.env` has no keys).

## 15. Trade pitches sent as you (Slack send token; Dec 6 2026)
Kyle's "send them but not say sent using claude" and "One tap per pitch": an approved pitch is posted from his own Slack
account with a second Slack app, so the reading token (`SLACK_USER_TOKEN`, §11) stays read-only.
1. api.slack.com/apps → **Create New App** → From scratch, name `Hawks pitches`, the league's workspace.
2. **OAuth & Permissions** → **User Token Scopes**: `chat:write`, `im:write`, `im:history` (nothing else, no bot scopes).
3. **Install to Workspace** → Allow. Copy the **User OAuth Token** (`xoxp-…`) with Ctrl+C at that moment.
4. Trigger.dev → the project → Production → Environment Variables → `SLACK_SEND_TOKEN`, paste with Ctrl+V, Save.
   The value never goes in a chat, a commit or a log.
Until it is set, approved pitches wait (the `hawks-execute` pass logs "SLACK_SEND_TOKEN is not set"). To stop sending,
delete the variable, tap Stop on the home page, or uninstall the app.

## 16. The baseball league's Slack (read only; Dec 9 2026)
Kyle's baseball league (the "AAA" league, commissioner Justin) talks in a **separate Slack workspace** from The Dynasty
Association. Kyle, Dec 9 2026: "yes" to reading it before he gets his team, "take over my cpmuter and do that please".
The `baseball-slack` task reads it every hour with a **second read-only user token**; the Hawks' read (§11) and the
claude.ai Slack connector stay on The Dynasty Association.
1. api.slack.com/apps → **Create New App** → From scratch, name `Baseball league reader`, the **baseball** workspace
   (AAA, the one Kyle joined from the league's email invite; its team id is `workspace` in `leagues/baseball/slack.json`).
2. **OAuth & Permissions** → **User Token Scopes**: `search:read`, `channels:read`, `groups:read`, `im:read`,
   `mpim:read`, `users:read`, `pins:read`. No bot scopes, nothing with `write` or `history`: the token cannot post.
3. **Install to Workspace** → Allow. Copy the **User OAuth Token** (`xoxp-…`) with Slack's Copy button at that moment.
4. Trigger.dev → the project → Production → Environment Variables → **`SLACK_BASEBALL_USER_TOKEN`**, Secret, paste
   with Ctrl+V, Save. The value never goes in a chat, a commit or a log.
5. **Deploy jobs** (Actions) so the task exists. It has **no schedule of its own** (the free plan's 10 are nearly
   used): each hourly `hawks-slack` run starts it once that hour when the variable is set. The first read backfills
   90 days and sends **one** summary push; after that each new post worth a look is pushed once (`docs/SLACK-INTEL.md`
   → The baseball league's workspace).
A token from the wrong workspace (the Hawks' one, or any team id other than `workspace`) is refused before anything is
stored: a non-blocking `baseball-slack-login-required` exception plus one push, like a revoked token. To stop the read,
delete the variable or uninstall the app.

## 17. Gwinnett's trade pitches sent as you (baseball send token; Dec 11 2026)
Kyle's card of Dec 11 2026 (thread "Build Gwinnett's trade agent"), "How should Gwinnett's trade offers reach the other
GMs?": **"Slack DM as you"**. Each pitch he approves goes as a DM from his own account in the **AAA** workspace, with a
third Slack app there that can only send, so the baseball read token (§16) stays read-only (`docs/BASEBALL-TRADE-AGENT.md`).
1. api.slack.com/apps → **Create New App** → From scratch, name `Gwinnett pitches`, the **AAA** workspace (team id =
   `workspace` in `leagues/baseball/slack.json`), never The Dynasty Association.
2. **OAuth & Permissions** → **User Token Scopes**: `chat:write`, `im:write`, `im:history` (nothing else, no bot scopes).
3. **Install to Workspace** → Allow. Copy the **User OAuth Token** (`xoxp-…`) with Slack's Copy button at that moment.
4. Trigger.dev → the project → Production → Environment Variables → **`SLACK_BASEBALL_SEND_TOKEN`**, Secret, paste
   with Ctrl+V, Save. The value never goes in a chat, a commit or a log.
5. **Deploy jobs** (Actions, or `pnpm run deploy` in `apps/worker` from the PC, §2) once after the merge, so the jobs
   send it.
Until it is set, approved pitches wait (the `hawks-execute` pass notes "SLACK_BASEBALL_SEND_TOKEN is not set"). A token
of any other workspace (the Hawks' above all) sends nothing: each pass checks `auth.test` against `workspace` first. To
stop sending, delete the variable, tap Stop on the home page, or uninstall the app.

## 18. The site's check that the jobs are alive (audit R-03; Dec 22 2026)
Everything that could notice a dead system used to run on the system that would be dead. Now `scans-dispatch` leaves a
heartbeat every 15 minutes and the site, on Vercel, reads it:
- **A chip on every page**: amber when no job has run for 45 minutes, red after an hour ("The jobs have not run
  since ..."). Nothing to set up; it appears after the first jobs deploy that writes the heartbeat.
- **A push from the site** when the heartbeat is over an hour old: Vercel calls `/api/cron/jobs-alive` six times a day
  (`apps/web/vercel.json`: about 5, 7 and 9 AM, noon, 3 and 6 PM PST; the Hobby plan runs each cron once a day at some
  minute of its hour, free). It opens one notice a day on the to-do ("The scheduled jobs stopped", never holds a
  league, closed by the next dispatcher pass) and rings the phones signed up to the app (§14), the one channel the site
  holds keys for. **One setting**: add `CRON_SECRET` on Vercel (Project → Settings → Environment Variables, Production;
  any long random value, e.g. `openssl rand -hex 32`, pasted by Kyle himself) and redeploy. Vercel then sends it with
  each cron call; without it the route answers nobody, so the push stays off and only the chip works.
- **It needs a phone signed up to the app** (audit Dec 27 2026, BUG-028): with no active phone the site's alarm reaches
  nobody. When Apple drops the last one (a "gone" answer), the jobs open one to-do item, "The app has no phone signed
  up", and send one Slack push; it closes by itself once a phone signs up again (§14: open the site on the iPhone's
  Home Screen app and turn notifications on).
