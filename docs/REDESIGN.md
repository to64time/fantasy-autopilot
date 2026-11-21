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
2. **Lineup and matchup pages** in the same components (the starting six as cards, the bench, the G-League, today's runs).
3. **Trades, cap, league and brainstorm pages.**
4. **Home, the inbox and the to-do** (the inbox as in the mockup: needs-you cards, the Approve card, earlier today).
