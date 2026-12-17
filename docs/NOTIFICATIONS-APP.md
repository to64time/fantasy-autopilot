# The notifications app — the deep dive (Kyle, Nov 5 2026)

Kyle asked for this deep dive before any code (Oct 29 2026: "when you build the app i want to do a deep dive on it with you first").
It was held in Session 4c, Thu Nov 5 2026, 5:55-6:10 PM PST, in three rounds of multiple-choice questions. His
answers are below, followed by the plan built on them. **Nothing is built until Kyle OKs this write-up.**

## Kyle's answers

| Question | Kyle's answer |
|---|---|
| What rings once the app exists | **Both the app and Slack ring everything** that rings |
| Kind of app | **Home-screen web app** ($0; Safari → Share → Add to Home Screen; no App Store) |
| What the app opens to | **One inbox, with an All tab and a tab per league** |
| Control per league | **Per group, ring or inbox only**; everything always lands in the inbox |
| ntfy | **Off once the app works**: kept until a week of app pushes has reached him, then turned off |
| Groups that ring by default | **Decisions, system warnings, move outcomes, league intel**; reminders and reports are inbox only |
| Quiet hours | **11 PM-7 AM PT, decisions excepted**: overnight only an Approve with a lock before 7 AM rings; the rest waits for 7 AM |
| Badge on the icon | **Things waiting on him**: Approves and by-hand to-dos still open |
| Slack | **Follows the same settings**: one set of switches; Slack gets exactly what rings in the app, when it rings |
| A tap on a notification opens | **That item**: a decision on its move with Approve / Reject at the top, a digest or talk push on its page, saved / not saved on the move's history |
| Devices | **iPhone only** (Slack covers the PC) |
| Inbox history | **The whole season**: a league's items are cleared when its season ends |

## What the iPhone allows (checked Nov 5 2026)

- **Push only once the app is on the Home Screen.** It needs iOS 16.4 or later, and the app must be opened from its
  icon. A page open in a Safari tab gets no push.
  Sources: [WebKit, Web Push for Web Apps on iOS](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/),
  [Pushpad](https://pushpad.xyz/blog/ios-special-requirements-for-web-push-notifications).
- **No buttons in the notification.** iOS shows the title, the text and the app's icon; a notification's `actions`
  are ignored. Approve from the app therefore takes two taps: the notification, then Approve. The Slack DM keeps its
  one-tap buttons.
  Sources: [Apple Developer Forums](https://developer.apple.com/forums/thread/726793),
  [browser support table](https://www.web-push-notifications.com/core-protocols-browser-implementation/browser-compatibility-reference/which-browsers-support-web-push-notification-actions/).
- **Every push must show a notification.** iOS allows no silent pushes. So the badge number is updated by each push
  and each time the app opens, not when a move is approved in Slack. After a Slack Approve, the number stays until the
  next push or until the app is opened.
- **Asking permission takes a tap.** The prompt has to come from a button press inside the home-screen app (Settings →
  "Turn on notifications on this iPhone").
- **The home-screen app has its own sign-in.** It keeps its cookies apart from Safari's, so Kyle signs in once inside
  the app; a sign-in lasts 90 days. A push still arrives while signed out, and a tap goes to the sign-in page and then
  back to the item (the Nov 5 sign-in fix).
- **Declarative Web Push** (iOS 18.4, [WebKit](https://webkit.org/blog/16535/meet-declarative-web-push/)) can show a
  notification without the app's own code running. It is kept in reserve; the standard service worker covers everything above.

## How it works

### The inbox (every push, recorded first)
- A new `notifications` table holds one row per push, with:
  - its league (or none, for a system-wide one), its **group** and **kind** (the 32 kinds below), title, text;
  - the page a tap opens and the ledger move it is about, if any;
  - when it was made, whether it rang, when it was held to (quiet hours), on which channels it went out, and when it was read;
  - its season.
- Row-level security is on with no policies, as on every table.
- Every one of today's 32 pushes is recorded here before it is sent. `apps/worker/src/lib/push.ts` `push` takes the
  group, kind, league and link, so no job sends without an inbox row.
- **`/inbox`** is the app's start page, with tabs **All · HypeSeason · Hawks** (one per league in the registry):
  - "Waiting on you" is pinned on top: moves awaiting Approve, by-hand to-dos and open exceptions, with the same
    Approve / Reject / Done / Skip buttons as the to-do (posted to `/api/act`);
  - below it, everything else, newest first, each with its group, its time in PT and an unread dot.
- A decision's row shows its live state from the ledger (waiting, approved in Slack / the app, saved, not saved), so
  acting in one place shows in the other. A Slack button tapped after an app Approve answers "already decided", as
  today.
- The site's current home (the to-do and the league cards) stays at `/`.

### The groups (today's 32 pushes, inventoried Nov 5 2026)

| Group | Default | What is in it |
|---|---|---|
| **Decisions** | rings | NFL plan alerts (Sunday, each T-90, waiver evening), "Still waiting for your Approve" before a lock, Hawks lineup alerts when not on auto, the Hawks' league fee after a trade and its 12-hours-left nudge (Dec 4 2026) |
| **System warnings** | rings | Held plans, stale data, the lock check's "not saved / no plan / approved but not saved", the cloud browser's sign-in and Browserless problems, Fantrax / FODS / Slack sign-ins, a Hawks plan breaking the rules |
| **Move outcomes** | rings | "Saved on Yahoo", "could not be confirmed", "not made", "Hawks lineup changed (+x)", "Hawks lineup not saved" |
| **League intel** | rings | Slack league talk naming a target (up to 3 a read), free agents who would start, the Monday trade-ideas digest, the NFL scans, HypeSeason's Tuesday trade ideas |
| **Reminders** | inbox only | Contract and trade deadlines (14 and 3 days out) |
| **Reports** | inbox only | The Tuesday scorecard; the test push |

Settings → Notifications has, per league, one switch per group, ring or inbox only. An inbox-only push is recorded
and shown, and never rings on any channel.

### Ringing
- A push that rings goes to the app (web push to every iPhone signed up) **and** the Slack DM. ntfy goes too during
  the trial week (below).
- **Quiet hours, 11 PM-7 AM PT:** a ringing push made in that window is held, except a decision whose lock falls
  before 7 AM. At 7 AM the held pushes ring together, app and Slack, as one summary per league if more than three wait.
  - The release is a delayed run that `daily-planner` (4 AM PT) books for 7:00 AM each day. No new schedule is needed;
    the free plan's 10 has 8 in use.
- **The badge** is the number waiting on Kyle (the to-do's needs-you count). Each push carries it, and the app resets it
  on every open and after each tap.
- **A tap** opens the item's own page:
  - a decision: its move, with Approve / Reject on top;
  - the digest: `/l/hawks/brainstorm`;
  - league talk: `/l/hawks/league`;
  - saved / not saved: `/l/<league>/activity/<id>`;
  - anything else: its row in the inbox.

### The home-screen app ($0)
- **The site as an app:** a manifest (`apps/web/app/manifest.ts`: name, start page `/inbox`, full screen, the site's
  paper and ink colours) and icons (192 and 512 px, plus Apple's 180 px touch icon).
- **A service worker** (`apps/web/public/sw.js`): shows each push, sets the badge, and opens or focuses the item's
  page on a tap.
- **Signing up the iPhone:** Settings → "Turn on notifications on this iPhone" asks iOS, then stores the
  subscription in a new `push_subscriptions` table (endpoint, keys, device name, last success, last error). Settings
  lists the devices and has a "Send a test" button.
- **Sending:** from the worker, with the free `web-push` library and VAPID keys (not a paid key, nothing to sign up
  for). Since Nov 21 2026 the pair is derived from APPROVAL_SECRET, which Trigger.dev and Vercel already share, so no
  key is pasted anywhere; a pair made with `pnpm vapid:keys` and set as `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` on
  both still overrides. The pushes go through Apple's own push service.
  - This is not a site we act on as Kyle, so Hard rule 7 does not apply.
  - A subscription Apple reports gone (410) is marked off, and Settings says so. Slack still rings, so nothing is lost.
- **Cost:** $0. No App Store, no Apple Developer Program, no new paid service; a few thousand small rows a season in
  Supabase.

### History
A league's inbox rows are cleared when its season ends: HypeSeason's after its last week is graded, the Hawks' after
the NBA season's last matchup. Moves keep their full history on the Activity pages either way.

## Step 1 as built (Kyle OK'd it Nov 5 2026, 6:12 PM PST; built that evening, branch `claude/dazzling-mayer-897dcd`)
- **`@fa/db` `notifications.ts`** with migration 0009 (`notifications`, RLS on):
  - `deliverNotice` records the row, then rings it, holds it (`held_until`) or leaves it in the inbox;
  - `DEFAULT_RING`, `ringFor` / `noticeGroups` read the league's `settings.notify.groups`;
  - `quietUntil` / `deliveryFor` apply the quiet hours;
  - `dueHeldNotices`, `markNoticesSent` / `markNoticesFailed`, `inboxNotices` (with the move's state),
    `unreadNoticeCounts`, `markNoticesRead`, `clearNoticesBefore`, `noticeSeasonStart` and `updateNotifyGroups`
    cover the release, the reads and the switches.
  - When the row cannot be written (say, before migration 0009 is applied), the push rings as it always did.
- **The worker:**
  - `lib/push.ts` `push(db, notice, message)` is the one way every job sends. Each push carries its league, group,
    kind, page and move: plan alerts, lock checks, held / stale / sign-in warnings, Yahoo and Hawks outcomes, scans,
    Slack talk, free agents, digests, contract reminders, the scorecard, and the test push (which always rings).
  - The stored message keeps no ntfy topic (`@fa/notify` `storedMessage` / `fromStored`).
  - `releaseHeld` sends what was held. A decision goes on its own; more than three others for a league go as one
    summary. It runs in the new `notify-release` task, which `daily-planner` books for 7:00 AM, and in
    `scans-dispatch`'s 15-minute sweep as the fallback. A send that fails stays held, at most two days. Each release
    claims its rows first (`claimHeldNotices` moves `held_until` 10 minutes on), so the two never both send one; a held
    decision whose move was settled overnight stays in the inbox and does not ring (audit BUG-101, BUG-102).
  - The PC executor's outcomes go through `deliverNotice` too.
  - The Hawks' ntfy button reads "Open Fantrax", or "Open the site" when the alert names a page (`composeAlert`
    `platformLabel`).
- **The site:**
  - `/inbox` and `/inbox/<league>`, with "Inbox" in the top bar: the to-do's Needs you on top, then every push.
    Each row shows its group, its league and time (PT), how it went out, and the move's state. "Mark all read"
    clears the unread dots.
  - `/n/<id>` marks a row read and opens its page; only a page on this site, else its row.
  - Settings → Notifications: one switch per group, ring or inbox only (`saveNotifications`).
- **Where step 1 differs from the plan above, and why:**
  - "Due before 7 AM" rings in the quiet hours. That covers a decision (due at its lock, or when its buttons expire)
    and also the lock check's warnings ("approved but not saved", "not saved"), which are due at the lock. A London
    game's lineup locks at 6:30 AM PT, and its warning held to 7 AM would come after the lock.
  - A league's inbox is cleared on Aug 1 before its next season (`daily-planner`), not on the day its last week is
    graded: the system knows the season, not the last graded week.
  - The inbox's rows link to a move's history page, which already has Approve / Reject. The buttons on the inbox
    itself are the ones in Needs you on top.
- **To go live after the merge:**
  1. GitHub → Actions → **Set up database** (applies migration 0009).
  2. **Deploy jobs** (the worker and the new `notify-release` task).
  3. Vercel deploys the site on its own.
  Until the migration runs, pushes ring as before and the inbox page says it is waiting for it.

## Step 2 as built (Kyle, "keep building", Nov 5 2026, 6:45 PM PST on; live once the keys are set, SETUP §14)
- **Sending:**
  - `@fa/notify` `webpush.ts` uses the free `web-push` library (3.6.7). `sendAppPush` sends one payload (title,
    text, the `/n/<id>` link, a tag, the badge) to every phone. A 404 / 410 marks a phone gone.
  - `sendPush` takes an `app` channel beside ntfy and Slack.
  - `vapidKeysFrom` picks the pair in force (the env pair, else `vapidFromSecret(APPROVAL_SECRET)`); `newVapidKeys` /
    `pnpm vapid:keys` make an override pair, on Kyle's PC.
- **Phones:**
  - `@fa/db` `push-subscriptions.ts` with migration 0010 (`push_subscriptions`, RLS on). `savePushSubscription`
    upserts by endpoint, and signing up again turns a phone back on.
  - `activePushSubscriptions`, `markPushResults` (last success and last error; off when gone) and
    `disablePushSubscription` cover the rest.
  - `waitingOnKyleCount` gives the badge: the to-do's Needs you (open exceptions, moves waiting for Approve or by
    hand, open scan findings).
- **The worker:**
  - `lib/push.ts` `sendEverywhere` adds the app channel to every push and to the 7 AM release, but only when
    the keys are in force (`env.vapid()`, the same rule as the site) and a phone is signed up (`appChannel`). Until a
    phone signs up nothing changes.
  - A tap opens `/n/<id>`. Pushes about the same move share a tag, so the newer one replaces the older on the lock
    screen.
  - `deliverNotice` hands `send` the row's id for that link.
- **The site:**
  - `app/manifest.ts` (Autopilot, start `/inbox`, full screen, icons in `public/icons/`), Apple's touch icon and
    web-app metadata.
  - `public/sw.js` shows a push, sets the badge, and opens or focuses the app on the push's page.
  - The proxy (`apps/web/proxy.ts`, `middleware.ts` until Dec 17 2026) lets the manifest, the service worker and the
    icons through without a sign-in. Every page still needs one.
  - `/devices` ("Phone notifications", linked from the inbox):
    - `components/EnablePush.tsx` says what is missing (the keys; the Home Screen on an iPhone; iOS permission), asks
      on a tap, subscribes, and posts to `/api/push/subscribe` (this site's posts only).
    - The page lists the phones with when the last push arrived, with **Send a test** (app only, recorded in the
      inbox) and **Turn off**.
  - The inbox and `/devices` set the badge on open (`AppBadge`).
- **Not covered:**
  - The PC executor's own pushes stay on Slack and ntfy (its `.env` has no keys).
  - Notifications on the PC's browser stay for later, by Kyle's word.

## The build, in three steps
1. **Inbox, groups, quiet hours** (built, above). The `notifications` table (migration), every push tagged and recorded, `/inbox`
   with its tabs, Settings → Notifications (ring / inbox only per group per league), quiet hours with the 7 AM
   release. Slack and ntfy follow the settings from this step on. Also fixes the inventory's small bug: the ntfy
   button labelled "Open Yahoo" on a Hawks alert (`packages/notify/src/alerts.ts`), named per platform. Tests on
   every path, a PR, and Deploy jobs.
2. **The home-screen app** (built, above). Manifest, icons, service worker, the iPhone sign-up, web push from the worker, links,
   badge, test push. Kyle adds it to his Home Screen and taps "Turn on notifications" once (no secret is involved).
   The VAPID keys are derived from APPROVAL_SECRET on both sides (Nov 21 2026: the pasted pair never reached both
   consoles), so nothing is pasted.
3. **ntfy off: done early, Nov 13 2026** (Kyle: "Turn ntfy off now"). The inbox showed ntfy refusing every push from
   Nov 6 to Nov 12 (`429 daily message quota reached`, Trigger.dev's shared address) while Slack delivered all of
   them, so no trial week was needed. `sendPush` sends to ntfy only when `NTFY_ON` is set (`@fa/notify` `ntfyOn`), on
   Trigger.dev and on the PC alike; Slack and, once the keys are set, the app's phones ring. With no channel set up at
   all, a push fails with "no push channel is set up".

## Step 4: the team pages (Kyle, Sat Nov 21 2026)
Kyle: "i want this to be an app i can click on everyday and it show me my team and all the info". His answers, multiple
choice: **a tab per team**, opening on the Hawks, with HypeSeason and the inbox beside it; on a team's page **all four**
groups, **"have front office on top"**: the front office, then the lineup and matchup, then injuries and league news,
then standings and the season. The app was not on his Home Screen yet.

- **`/app`** opens the first team's tab (the Hawks); `/app/<league>` is a team's page. A bar of tabs on top: one per
  league in the registry, Hawks first, then **Inbox**. The manifest's start page becomes `/app` (its `id` stays, so the
  app is the same app); the top bar gets a **Today** link.
- **The Hawks page**, top to bottom, each section from the snapshots the site already reads, with its time:
  - a line when something waits on Kyle (the to-do's Needs you), linking to the inbox;
  - **Front office:** payroll and cap band with the room under each line (FODS's read; flagged stale when FODS's read
    is more than two days old), the contracts board's counts, the next deadlines, the top trade ideas of the night;
  - **Today:** the matchup (score expected, win chance), the lineup's state, the six starters with tip-off times in PT
    and their projection, the bench;
  - **Injuries and league news:** my players on ESPN's injury list (status, injury, return date, the note), and the
    league's Slack talk that names my team or my players (else the newest trade-block and deal posts);
  - **Standings and season:** record, rank of 30, Fantrax's playoff odds, points for and against, and the teams around
    mine.
- **The HypeSeason page**: the same order. Front office: the trade deadline and the week's trade ideas. This week: the
  matchup, win chance, the lineup and its state. Injuries: my players with a status. Season: record, playoff and title
  odds, and the playoff table.
- Read-only: every button and every detail stays on the league's pages, linked from each section. Pure shaping in
  `apps/web/lib/today.ts` with tests; no new table, no new job, $0.

## Open
- None blocking. Later, by Kyle's word: notifications on the PC's browser (where buttons do show); Declarative Web
  Push if the service worker ever proves unreliable on iOS.
