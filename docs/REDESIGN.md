# The site's redesign (Kyle, Nov 21 2026)

Kyle: "lets make the website look way better. i want it to look start of the the art. lets brainsstrom toghet before you
start to build". His answers (`docs/DECISIONS.md` → Nov 21): a sports-app feel, dark by default, Sleeper as the
inspiration, every part of the site; the look is **C's broadcast style with A's front office**, and the mockups' layout
is the build ("but i like the layout"). The mockups: the Design canvas "Autopilot redesign concepts" (Claude artifact,
private to Kyle): the Hawks tab, the HypeSeason tab, the Hawks lineup page and the inbox, built on Nov 21's real data.

## The look
- **Dark, always:** ground `#0B1220`, surfaces `#121B2E` / `#1A2540`, the deep bar `#060A13`, ink `#F1F4FA`, muted
  `#B7C0D1` (9:1 on the surface). One accent, volt `#C1D32F` (dark text on it), for go / good / the slot labels; warn
  `#FFC46B`, bad `#FF6B6E`. Every text color passes 4.5:1 on its ground.
- **Each team its color:** the header band, the scorebug block and my standings row take the team's color (Hawks red
  `#C8102E`, HypeSeason purple `#4A2A8C`; `lib/today.ts` `teamColor`). Opponents get a neutral slate (no invented
  team colors).
- **Type:** Archivo italic 900 for headings, numbers and the scorebug (broadcast); Inter for the rest (Google Fonts, $0).
- **Shapes:** cards and buttons rounded 8px; the scorebug, the skewed team tabs and the ticker square.
- **No headshots or logos for now** ("no need for headshots right now"): team-colored abbreviations instead. Any image
  source later needs its terms checked first (CLAUDE.md, hard rule 5).

## The steps (each its own PR; Kyle looks on his phone before the next)
1. **The theme and the team tabs:** the whole site dark with the new type and colors (`app/globals.css` tokens, so every
   page changes at once); `/app/<league>` laid out as the mockups: the team band with the tabs, the live-desk ticker,
   the needs-you strip, the front office card (payroll, cap tiles, the contracts bar, the countdowns, the trade idea),
   the scorebug and the starters, the injury report and the league's talk, the standings / the playoff race. A trade
   idea opens the Trades page with that trade loaded and graded, and "More trade ideas" opens the Trades page (Kyle:
   "when i click on trade ideas i want that to open up the trade page").
2. **Lineup and matchup pages** in the same components (Kyle: "start step 2"). Built: every league page's header is the
   team band (TODAY back to the team page, MENU to the site; the league's tabs on it; the freshness strip below);
   the Hawks lineup as the mockup (the save, the starting six as cards, the bench with each player's per-game value,
   the G-League; the season detail table and the lineup history below); the NFL best lineup as rows (slot, kickoff,
   range, status); both matchup pages on the scorebug (`components/Broadcast.tsx`, shared with the team pages), the
   Hawks' likely range and their starters, the NFL swing players and the playoff race with bars.
3. **Trades, cap, league and brainstorm pages** (Kyle: "start step 3"). Built: every table's header row on the deep
   bar (all pages); the Cap page's header as the front office (payroll, the band, each line as a tile); the League
   page's deadlines as countdown tiles and its trade ideas as cards (tags and Grade / 👍 / 👎 kept); the NFL Trades
   page's ideas as cards (market figures as chips, the buttons kept). The Brainstorm and the Hawks Trades page take
   the theme as they are. Nothing wider than the phone: tiles wrap long words and links, tags wrap (the cap's long
   league-fee tag pushed the page sideways before), big numbers never split.
4. **Home, the inbox and the to-do** (Kyle: "yes pr and merge step 3 and start step 4"). Built: Home and the inbox on
   the dark band with the team tabs (Home adds Activity, Exceptions, System and Phone; the inbox its league filters,
   team names without the league in brackets); every to-do item a card with its league's badge (ATL red, HYPE
   purple; `lib/today.ts` `teamAbbr`) and its buttons as before; "Needs you" in red; the feed under "Earlier"; the
   league cards in their team's color, opening the team page.
5. **Fits any phone or tablet** (Kyle, Nov 21 evening, a screenshot from his iPhone: "see how its cut off a little can
   you make it so it fits any phone or tablet"). His screenshot showed the Hawks team page laid out about 390px wide
   with only about 340px on screen (drawn at ~115%, a step of Safari's aA zoom), the left edge cut; Chromium fit it at
   every width, so the fix holds whatever Safari does. Built (`app/globals.css`): the root clips sideways overflow
   (`html` overflow-x hidden, `body` clip), so a spill cannot widen an iPhone's layout or let the page pan (tables and
   tab strips still scroll in their own boxes); long words wrap; no double-tap zoom (pinch still works); the big
   numbers, headings, scorebug, tiles and rows scale with the screen (`clamp`, unchanged at 390px); the band's
   TODAY / MENU drop below the team's name when both do not fit; forms, selects and buttons never wider than the
   screen; the team pages in two columns from 900px (front office | tonight, injury report | standings). Checked on a
   local copy of Nov 21's data: 16 pages at 18 widths, 250-1180px, nothing past the screen edge.
