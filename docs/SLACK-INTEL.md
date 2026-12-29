# League talk: the league's Slack as data (League Intelligence, Trade Desk, Operations)

Built Oct 28 2026 on Kyle's pick "B, Slack" (the build plan's "Slack for scouting other teams"). The Dynasty
Association talks on Slack (`thedynastyassociation.slack.com`): the trade block, the player agents, finalized deals,
G-League moves, announcements, and the owners' DMs with each other. This reads it as data for the League tab and the
trade ideas, and drafts replies. **Nothing here posts to Slack**: every reply is drafted for Kyle, who sends it himself
(the charter's "Operations drafts, Kyle posts", Oct 27 2026).

## Kyle's choices (Oct 28 2026, multiple choice; `leagues/hawks/front-office.json` → `slack`)
1. **A Slack app with his own user token**, read scopes only, pasted on Trigger.dev as `SLACK_USER_TOKEN` the way
   `FODS_COOKIE` is (SETUP §11). His claude.ai Slack connector keeps reaching the workspace in chats; the token is for
   the jobs. If the workspace needs an admin's approval for apps, Memphis (the commissioner) approves it once.
2. **Every channel and his chats with the other team owners** (public and private channels, group DMs, DMs).
3. **Read and draft**: each post is parsed; the Trade Desk's ideas are matched to it; a thumbs-up has Operations draft
   the Slack reply (and the WordPress post for when the trade is agreed), which Kyle edits and sends.
4. **"League talk" on the League tab plus targeted pushes**: the last 30 days per team (who they are shopping, the
   positions they ask for, what they offer, their deals), a "Says" column on the map, the ideas re-ranked so a team
   shopping a player we would get comes first, and a push, once per post, when a new post names a player on Kyle's
   target list or a need one of his players to sell fills.

## How Slack is read (`@fa/connector-slack`, `apps/worker/src/lib/hawks-slack.ts`, the `hawks-slack` schedule)
- **Every hour, 6 AM-11 PM Pacific** (`0 6-23 * * *`; the free plan fires each schedule at a fixed minute up to an
  hour later). The project then uses 7 of the free plan's 10 schedules.
- **One `search.messages` call per 100 messages** with the query `after:<day>`, sorted by time: everything Kyle can see
  since the newest message already stored (two days back, de-duplicated by channel + ts). The first read backfills 90
  days (Slack's free plan shows no more) and **never pushes**. `conversations.list` and `users.list` name each
  conversation and poster each run. Why search and not channel history: Slack's May 2025 limits give a new
  non-Marketplace app one `conversations.history` call a minute of 15 messages, unusable for 20 channels; search covers
  every channel and DM at Tier 2 (20 calls a minute), three seconds between pages.
- **Scopes** (user token): `search:read`, `channels:read`, `groups:read`, `im:read`, `mpim:read`, `users:read`. No
  `chat:write`, no history scopes: the token cannot post even by mistake.
- **Stored**: a `slack-messages` snapshot per read with the new messages and the directories; a `hawks-league-talk`
  snapshot with the parsed talk (and its trade offers, below) whenever something is new; `hawks-talk-pushed` with the
  posts already pushed and `pending` (posts whose push failed: retried at each hourly read for 24 hours, then dropped;
  audit BUG-107).
- **Edits** (the Dec 27 audit, BUG-015; the recommended answer, "push an edited offer or DM again as edited"): an
  edit keeps the post's ts, so a known post whose text a read finds changed is stored again with `editedAt`, its offer
  and talk are rebuilt from the new words, and its push goes again once per edit, opening "Edited:". A reply drafted to
  a post that was edited since is not sent. A deleted post is not seen (search does not return it).
- **A refused token** (`invalid_auth`, `token_revoked`, `missing_scope`, or no token at all) raises a **non-blocking**
  `slack-login-required` exception and one push ("Add or refresh SLACK_USER_TOKEN"); the lineups never stop for it; the
  next good read resolves it. Any other error is logged and the hour is skipped.
- **Hard rule 7** (no request from Trigger.dev to a site we act on as Kyle) is about browsing Yahoo and Fantrax as him.
  Slack's own Web API with a token Slack issued is an API client, not a scrape: it runs from Trigger.dev directly, no
  Browserless, no cost. **$0**: the Slack app is free; the hourly run is a few seconds of compute.

## The 11 channels (Kyle, Mon Dec 7 2026, 5:54 PM PST: "i need you to scan all of these when you do your scan")
He sent a screenshot of his Slack sidebar. Every Slack scan covers all of these channels and his DMs and group DMs:

| Channel | Id | Read as |
|---|---|---|
| #dynasty-association-news | C05L9KP7TS6 | other |
| #finalized-officialdeals-agentspostonly | C05ME3XMVRS | finalized deals |
| #general | C022B837K9V | general |
| #gleaguebidding | C09LZ35Q8CT | G-League moves (WOJ Bombs' bids and outbids, the commissioner's notices) |
| #league-announcements | C02560R45L7 | announcements |
| #payroll-updates | C03M48LBVFD | other (the commissioner's billing per move) |
| #questions-or-commish-help | C02DX2HGKBK | other (the commissioner's rulings) |
| #rostertransactions | C02E5NSTF6G | roster moves (WOJ Bombs: signings, G-League wins, send-downs, IR) |
| #tradeblock | C02EJ5Q9NK0 | trade block |
| #website-issues-or-help | C0BDNKE0JG4 | other |
| #woj-bombs | C02NMC6KXU2 | news feed (WOJ Bombs' trades, the weekly stat report) |

- **The hourly read covers all 11 already**: `search.messages` reads everything Kyle can see, with no channel filter.
  This was checked Dec 7 against production's `slack-messages` snapshots: each of the 11 had messages stored in the
  30-day window, and each channel's newest message matched Slack. What it pushes is a narrower set (League talk,
  offers, DMs, other leagues, summer dates, feed trades, each described below).
- **A scan in a chat** (Kyle's Slack connector) reads each of the 11 by its history (`slack_read_channel` from the
  last scan) and the DMs and group DMs (search `after:<day>` with `channel_types` `im,mpim`). It reports every channel,
  including the quiet ones. The connector's search leaves bot posts out unless `include_bots` is true, and WOJ Bombs
  (FODS's feed: trades, signings, G-League bids and wins) is a bot. A search alone with the default setting misses
  the feed.
- A new channel Kyle joins is added here on his word.

## How the talk is parsed (`@fa/planner` `nba/league-talk.ts`, subpath `nba-league-talk`; rules, not fits)
- **The window** is 30 days (Kyle). Older messages stay stored for chats.
- **A post's kind comes from its conversation**: a channel named `trade…` is the trade block; `finaliz…` or
  `official…deal…` finalized deals; `agent…` the agents; `callup` / `senddown` / `g-league` G-League moves;
  `announce…` announcements; `general`; a DM or group DM is a DM; anything else "other". In the Dynasty Association
  (Oct 28 2026): `#tradeblock`, `#agents-public-channel`, `#finalized-officialdeals-agentspostonly`, `#callup-senddown`,
  `#league-announcements`, `#general`. **Nov 22 2026:** a channel named `…transaction…` is the site's roster moves
  (`transaction`, #rostertransactions) and `woj…` / `…news…` its news feed (`news`, #woj-bombs), where FODS's own
  account, WOJ Bombs, posts one fixed line per deal; `#payroll-updates`, `#questions-or-commish-help` and
  `#website-issues-or-help` stay "other".
- **The poster's team**: Kyle's list first (`leagues/hawks/slack.json` → `owners`: a Slack user id, handle or display
  name → the Fantrax team id, by his word). Else a **unique** match of his Slack name to a franchise: the whole franchise
  name inside it ("Los Angeles Lakers (Justin)"), "LA" read as "Los Angeles", or exactly one franchise's nickname (the
  last word, four letters or more: "Detroit Pistons (Bryan)" → Pistons; "Portland Trailblazers" → Blazers). A name
  matching nothing or two franchises is listed under "not matched", never guessed. Kyle's own posts are his team's.
  **Nov 5 2026 (Kyle's word):** `owners` ties Cavs-kyle → Cleveland, Zach (Magic) → Orlando and OKC JasonN → Oklahoma
  City by Slack user id; `notTeams` (id → what it is) names the accounts that are no franchise (WOJ Bombs, the league's
  news feed of FODS signings; Billy the Kid Sports Agency and The Boys Sports Agency, agent accounts): their posts stay
  in the talk, never matched to a team, and are not listed under "not matched". Some franchises have more than one
  Slack account: "Orlando Magic (Jason)" matches Orlando on its own; "Cleveland Cavs", "Cleveland Cavs (Elijah)" and
  "Matt Hunt (OKC)" match nothing and have not posted in 30 days, so they are not in the list: if one posts, it shows
  under "not matched" for Kyle's word.
- **Players named**: the 30 rosters of the latest league map (`hawks-league` → `values`), matched in the text by **full
  name** (the same key as the FODS name match: no diacritics, suffixes or punctuation), by a **nickname Kyle listed**
  (`slack.json` → `nicknames`: "Wemby" → Victor Wembanyama), then by a **unique last name** of four letters or more
  that is **not an everyday word** (`COMMON_WORD_SURNAMES`: Ball, Young, Green, Brown, Bridges, Hart… match by full name
  only). A first name alone ("Ja") is never matched. A last name two players share is listed as unmatched.
- **Shopping**: in a trade-block post, DM or general post, a named player on the poster's own roster. **Wants**: a named
  player on another roster. **Needs**: positions (guard / forward / center words) in a sentence that asks ("looking
  for", "need", "upgrade at", "hoping for", "in the market for"…) and does not offer. **Dec 6 2026:** a position letter
  counts too in a wanting clause ("Looking for a G upgrade", "Need an F/C"; "G League" is no guard), and so does a
  question to the block that names a position ("Any guards otb?", "anyone have a big available?": a sentence ending in
  "?" that starts "any…", "anyone…", "who has…"), though "otb" / "available" are offer words. Both #tradeblock asks of
  Dec 4-5 (Lakers, Clippers) had read as no need, so neither was pushed. **Offers**: picks, expiring money,
  young players in a sentence that offers ("available", "otb", "on the block", "listen on", "cut deals on", "willing"…).
  **Listens on everyone**: "willing to listen on everyone" and its kin.
- **Real NBA or this league** (Kyle, Dec 6 2026: "some of the talk is about the real NBA and some of the chat is about
  this league"; `talkTopic`, `TalkPost.topic`): a post in an open channel (#general, announcements, the other
  channels) is read for shopping, needs, offers, "listens on everyone" and trade offers only when it is about this
  league: a word only its trading uses ("otb", "dm me", "my team", "cap space", "would you do", "Fantrax", "FODS"…), or,
  with no real-NBA news word ("Woj", "Shams", "reports", "tonight", "last night", "injury", "benched", "dropped 40"…),
  a first-person ask or offer ("I need a center"). A news word with no league word is `real-nba`; neither is
  `unclear`; both stay in the talk for reading only. The franchises' names decide nothing: every team here carries its
  NBA franchise's name. The trade block and DMs are this league by their channel.
- **Joining another league** (Kyle, Dec 6 2026: "if people talk about joining other leagues let me know it doesnt
  matter the sport"; `nba/other-leagues.ts`): a post in any channel (never a DM, the feeds or Kyle's own) with a
  recruiting or joining word ("join", "spot open", "need 2 more owners", "orphan", "buy-in"…), a league named (or an
  invite link) and a sign it is another one (a sport or site this league is not, "another / new / a … league", a
  Sleeper / ESPN / Yahoo / Fleaflicker / MFL / Fantrax invite link, a "G League version") is one push of its own kind
  (`other-league`), at most two a read, once per post. "G League" alone is the NBA's minor league.
- **Per team**: posts, owners seen, last post, shopping (newest first with the post's date), needs, offers, listens on
  everyone (any post in the window), DMs with Kyle, deals.
- **The deals** (Nov 22 2026, Kyle: "Fix the deals"; until then a signing tagged `@owner` or a line of the site's feed
  counted for no team: Golden State showed none after the Morant trade and three signings). In order:
  1. **The site's feed** (`feedDeals`, in `news` and `transaction` posts only), its shapes as posted in Nov 2026:
     `*Trade* — A send … to B for …` (one deal per side, each in its own words: "Traded X to B for Y"), `*P* — <agency>
     accepted offer|extension from T (terms)`, `*P* called up from` / `sent down to the G-League (T)` (with or without
     `Approved:`), `*T* requested to call up|send down *P*` (dropped once the feed approves the same move), `*T*
     converted *P* to a two-way contract`, `*T* placed *P* on IR`, `*T* signed *P* to a … contract`. The team must spell
     exactly one franchise ("LA Clippers" is Los Angeles), else the line counts for no one. Injury-status lines, the
     commissioner's "Breaking News" (the feed has the same trade) and stat reports are not deals. A line in
     #rostertransactions in a shape not listed is credited to the franchises it names in full, in plain words.
  2. **The agents' finalized-deal posts**: the franchises named (whole names or nicknames) and the owners tagged
     (`<@U…>`, matched as a poster is: Kyle's `owners` first, else a unique name match). A signing or extension the feed
     lists for the same team within three days, naming the same player, is counted once (the feed's line).
  3. **An owner's own call-up post** in #callup-senddown that says up or down; the commissioner's replies ("Done!") and
     `@channel` notices are no moves.
  Each post that records a deal carries `aboutTeamIds`, so a team's filter on the League tab shows the feed's lines
  about it; the to-do's league talk counts a post about the Hawks' deals as about Kyle. A tag reads "@<display name>"
  in the stored text, as Slack shows it. **Agents' posts** are listed, and an agent naming a rostered player is noted (a tell, not a free agent).
- **The ideas** (`rankIdeasByTalk`): an idea whose "get" the team is shopping comes first (stable otherwise, so the
  contracts board's sells-first order holds within each group); each idea carries the shopping names and the stated
  needs a "give" fills. The nightly sweep applies it from the latest talk (`talkNote` on the snapshot).
- **The pushes** (`talkPushes`): a new post that is not Kyle's, in the trade block or general, that names a player
  on his **target list** (the players in tonight's ideas' "get" and on the free-agent lists) or asks for a position one
  of his **sells** (the contracts board's list) plays. Once per post; at most 3 a run (the rest wait on the League tab);
  never from the backfill. A post that offers Kyle a trade gets the offer's own push instead (Trade offers, below). A
  DM is no longer League talk's push (Dec 3 2026): every DM has its own (Every DM, below), with these lines in it
  (`talkNewsLines`).
- **The reply** (`draftSlackReply`): plain text, addressed by the owner's first name when his Slack name carries one in
  parentheses, naming his post and the players, the trade in his terms (his window's gain by our numbers), the salaries
  when checked, and a note that Kyle edits and sends it.

## Trade offers (Kyle, Nov 25 2026: "When this happens I would like to see the trade and all the player contracts and/or draft picks")
His multiple-choice answers: **"Push + trade page"**, **"Contracts + grade"**, **"DMs + public posts"**. The case that
asked for it: the Memphis owner's DM of Tue Nov 24 2026, 9:16 AM PST ("Would you consider / Fox / For / Kuzma / Poole /
——— / Or / Fox / For / Kuzma (or poole) / Prescious (after 12/1)"), three versions: Fox for Kuzma + Poole, Kuzma +
Achiuwa, Poole + Achiuwa. `@fa/planner` `nba/trade-offers.ts` (subpath `nba-trade-offers`; pure).
- **Which posts** (`detectTradeOffers`): another owner's DM or group DM with Kyle, or his trade-block / general post that
  names a Hawks player; never Kyle's own. An offer has something on both sides, a Hawks player or pick and one of the
  poster's: a post naming only Hawks players ("Would you move Kuzma?") is a want, not an offer. It must also read as one:
  a "for" between the two sides, or an asking phrase ("would you", "offer", "trade", "how about"…).
- **Names, on the two rosters only** (the poster's and the Hawks', tonight's league map): the full name or a nickname
  Kyle listed, then a last name unique on the two rosters (an everyday-word surname too, "Fox", when written with a
  capital; League talk's league-wide matcher never takes one), then a first name unique on them ("Zion"; never a
  `COMMON_WORD_FIRST_NAMES` one like "Will", nor Kyle's own name in "Kyle, would you…"), then a one-letter slip in a word
  of six letters or more that fits one player only ("Prescious" → Precious Achiuwa, shown as read). A name the two
  rosters share ("Johnson") or a capitalised name on neither ("Seth Curry"; "Bob Poole" is not Jordan) is listed as
  unresolved, never guessed. A post with no capitals at all lifts the capital rules.
- **Sides by roster**, never by word order ("Kuzma for Fox" and "Fox for Kuzma" are the same offer). **Picks** ("my 2027
  1st", "your 2027 1st", "the 2028 2nd (LAC)", "1st from LAC", "a first"): the side is the one "my" / "your" names, else
  the side of the "for" the pick sits on; resolved on that team's Fantrax pick list when exactly one pick fits ("my"
  prefers the poster's own); else kept as written and flagged ("a first": Portland has 3 1sts that fit).
- **The lottery effect in the push** (Kyle, Nov 30 2026: "build the lottery effect into offer alerts"): an offer that is
  pushed carries the lottery effect of its first version, from last night's finish odds (`docs/NBA-FINISH-ODDS.md` → In
  the trade grade; `offerLotteryLines`, the same replay as the Trades page): Kyle's wins, play-in, bottom-3 and #1-pick
  chances before → after, the poster's playoff chance and wins, every 2027 first that changes hands, and Kyle's own
  firsts whose #1 chance moves a point or more. The other versions are on the Trades page. No finish odds yet (or no
  inputs): the push goes out without it and the run's note says why.
- **Versions**: a line of dashes or a line "Or" splits alternatives; "X (or Y)" and "X or Y" on one side are one version
  per choice; at most 6 (`MAX_OFFER_VERSIONS`), and a post with more says how many. A parenthesis that is neither an
  alternative nor a pick's team ("(after 12/1)") is a timing note on the name before it.
- **Answered**: Kyle's later posts in the same DM (or, in a channel, in the offer's thread), up to the poster's next offer
  there, are the offer's `replies` (`reply`, the first). Kyle, Nov 25 2026: he had answered the Memphis DM, "I'll look
  into it" (Tue Nov 24, 9:25 AM PST) and then "no thanks im not looking for that long term contract" (Wed Nov 25, 11:13
  AM PST), as production's talk shows.
- **Stored** on the `hawks-league-talk` snapshot as `offers` (no table of their own), each player with his FODS contract
  (`apps/worker/src/lib/hawks-offers.ts`, `offerContracts`): the Hawks' from My Team, then their cap table, then the
  Rosters page; the other team's from its newest cap table (`fods-cap-tables`, every season, monthly; the kept pages read
  again by today's parser, which reads production's Nov 22 Memphis page: Fox $46.5M, $51.9M, $54.4M, $56.9M, $59.3M
  player option, UFA 2031-32), then the nightly Rosters page (this season only), with the read dates.
- **The push** (`offerPush`, inbox kind `trade-offer`): one per offer post, never also a League talk push, never from the
  backfill or a capped read, once per post through `hawks-talk-pushed` (a failed one retried for a day), at most 3 a run
  beside League talk's own 3 (`MAX_OFFER_PUSHES`); **never for a public offer Kyle has answered** in its thread by the
  time the read sees it (a DM offer pushes answered or not since Dec 3 2026, "You answered <time>: "…"" in it: Every
  DM, below), **nor for one posted more than a day before the read** (`OFFER_PUSH_MAX_AGE_MS`: a backlog after a gap is no news), so
  the Memphis DM itself never pushes after the deploy. Title "Memphis offers Fox for Kuzma + Poole (3 versions)"; body:
  where and when (Pacific), each version with this season's salary of every player named and its picks, the timing
  notes, what was not matched; it opens the Trades page with version 1 and the offer.
- **The Trades page** (`/l/hawks/trades?offer=<id>`): Kyle's replies first when he has answered, the latest on top ("You
  replied <date>: <text>", then "Earlier, …"), the post quoted with its Slack link, each version as a link (the one graded in bold), the timing notes, the
  typos read, what is unmatched; every offer in the window listed, open ones first. Under the grade: **Contracts**
  (every player, every season, FODS's option / cap-hold / UFA marks, the page and its date; every pick with its original
  team), **your books by season** (incoming less outgoing; a cap hold or qualifying offer listed as renounceable, never
  counted; a season a page does not show is unknown, never $0) and the **Red Team's case against** (templates over the
  page's numbers, no model: the seasons it loses value, salary added in the compete season 2029-30, an incoming player
  option, the league fee and the tax band, the Capologist's illegal / unclear findings, a timing note on a player in the
  trade, age by 2029-30, the other side gaining more, what is unknown or unmatched). League talk marks an offer post and
  links its Trades page.

## Trade inquiries (Kyle, Dec 1 2026: "Counters for inquiries")
His multiple-choice answers: **"DMs only"**, **"3 versions + theirs"**, and on whether to notify one he has already
answered, "dont post anything until i tell you to", then **"Notify me, post nothing"**. The case that asked for it: the
Knicks' DM of Tue Dec 1 2026, 6:33 AM PST, asking about Achiuwa by his first name alone, then at 7:11 offering Bagley on a
similar but expiring deal (summarized: a private DM; graded by hand in Session 4z: the Brainstorm's engine does it now). `@fa/planner` `nba/trade-inquiries.ts`
(subpath `nba-trade-inquiries`; pure) and `inquiryCounters` in `nba/brainstorm.ts`; the worker's `lib/hawks-inquiries.ts`.
- **Which posts** (`detectInquiries`): another owner's DM or group DM with Kyle (never a channel), not an offer, that names
  at least one Hawks player **in a sentence that asks** ("interested", "lemme know", "available", "price", "what would
  it take", "would you move", and since Dec 3 2026 "anyone interest you … for Kuzma", "anybody you like", "catch your
  eye"…; `ASKING`) and does not say no ("not interested in Poole anymore", "pass on"; `DECLINING`).
  Since the audit of Dec 1 2026 the asking words count only in the player's own sentence and the everyday verbs alone
  ("need", "want", "maybe", "thoughts", "deal", "do you") are not asking: "Did you see Poole last night? I need to
  watch more" is small talk. Kyle's own first name is never a player's (`ownFirstNames`, from his posts' author, with
  or without brackets: "Kyle what would it take to get Poole" asks about Poole, not Kyle Kuzma; the offer reader uses
  the same list). The names are the offer reader's (`readOffer` on the two rosters), which now keeps the
  readings with one side only (`oneSided`: Kyle's side, a want; theirs, what they put up) instead of dropping them, and
  takes a lower-case first name right after an asking phrase (as the Knicks' Dec 1 DM named Achiuwa; elsewhere a
  lower-case word in a post with capitals is still never a first name). League talk's own matcher had missed that name:
  its `wants` stay as they were. At most 3 players a post ("Maybe Achiuwa or Poole": both).
- **Theirs**: the poster's later posts in the same DM, up to a day and before their next inquiry or offer there, that name
  players of their own and none of Kyle's ("I have bagley…" → Bagley; Indiana's "offering Ayton's expiring contract + two
  2s" after "Interested in Poole" → Ayton). Kyle's posts after it are its replies; they stop nothing.
- **The counters** (`inquiryCounters`, per player asked about): the Brainstorm's sell of that player to that team, ask /
  expected / walk-away, built from the same candidates as the nightly ideas (up to two of their picks, alone or with a
  rising young player or their cheapest salary, Kyle's "wrong player" and "gives too much" on that idea applied), each
  version through the CBA check, which refuses a pick the Stepien rule keeps them from sending and tries withholding when
  the salaries fail; when no version leaves them even, **the best one for Kyle that costs them at most 1 a game**
  (`BEST_FOR_YOU_SLACK`), else the one that costs them least of those that gain him anything, saying what they lose;
  and **theirs, as named** (his player for their named players), kept even when its salaries fail (the check says why).
  An untouchable player (Peterson) gets a note, no counter. The input is the nightly brainstorm's (`brainstormInput`),
  built from the stored reads: the `hawks-league` snapshot's values, map and window, FODS's My Team and Rosters pages,
  the talk, Kyle's reactions; salary is checked, not weighed (the going rate is the board's, at night).
- **The push** (`inquiryPush`, inbox kind `trade-offer`): one per inquiry, whether or not Kyle has answered it, and one
  per later post that names their players once the inquiry was notified ("New York named Bagley for Achiuwa", with the
  version built on them); never from the backfill or a capped read, never for a post over a day old, never also as
  League talk, at most 3 a read (`MAX_INQUIRY_PUSHES`; the rest wait for the next read). Title "New York asks about
  Achiuwa: your counters"; body: the post (Pacific time), what they named, per player every counter as a line (what
  comes back, both sides' change a game, the salary check), the notes, **the contracts board's call** on the player
  ("Your contracts board: keeper, 1,021 now → 813 in 2029-30 (line 758)."), **the lead counter's lottery effect** (last
  night's finish odds with inputs, as an offer's), and **a drafted reply marked "not sent"**: nothing is posted; Kyle
  tells a chat to send it (CLAUDE.md → Slack posts). It opens the Trades page with the lead counter loaded (his player,
  their players, their picks as `tpicks`), where the grade, the contracts and the case against are.
- Without dynasty values or trade rules the inquiry is still notified, saying why it has no counters; a counter that
  fails outright the same.

## Open offers (build E; Kyle, Dec 3 2026: "E: open offers list", "Button + 7 days quiet", "Page + push on reply", "Top of Trades page")
The case that asked for it: four Thybulle offers out at once on Dec 3 (Charlotte, Boston, Denver, New Orleans), Kuzma in
Denver's counter and Indiana's offer, Achiuwa with the Knicks and the Lakers. `@fa/planner` `nba/open-offers.ts`
(subpath `nba-open-offers`; pure), the worker's `lib/hawks-offers.ts` and `lib/hawks-slack.ts`, the site's
`lib/open-offers.ts` and `components/HawksTrades.tsx` `OpenOffers`.
- **Kyle's own offers** (`detectSentOffers`): his post in a DM or group DM with a matched owner (in a group DM, the
  teams in it come from the members in its `mpdm-<handle>--<handle>-1` name and its posters; the offer goes to the one
  team it reads on, then the one whose players it names, then the one it tags or names by owner or franchise; a post
  that still fits two teams is left out, never guessed; its answers are that team's posts only), read by `readOffer` from
  his side (`writer: "hawks"`: only the owner words turn round, so "one of your 2nd rounders" is the other team's pick;
  sides are by roster as always), kept when it reads as an offer with a version. The owners' first names from their Slack
  names ("Denver Nuggets (Sam)") are never a player's first name, so "Hey Sam, would you do…" is never Sam Hauser.
  Contractions are filler ("I'd want the 1st…"). Each carries the other team's posts after it as `answers`. A
  one-sided post ("Still open on moving Kuzma though. What could you do now?") is not an offer.
- **The rows** (`offerThreads`, stored on the talk as `offerThreads`; `offerRows` on the page and in the worker): one
  per DM, group DM or channel thread with an offer either way, its newest offer (yours or theirs) and its newest post by
  Kyle or that team; **whose move** (theirs when Kyle posted last). Status: **open**; **Done** or **Dead** from the page
  (`leagues.settings.offerCloses`), holding while the newest offer is the one closed, so a newer offer opens the row
  again; **quiet** when neither side has posted for 7 days (`OFFER_QUIET_DAYS`). Closed rows stay below the open ones,
  with Reopen for Done and Dead.
- **Conflicts**: a Hawks player or pick in the newest offer (any version) of two open rows with different teams; the
  page warns on each ("Matisse Thybulle is also in your open offers with Boston (yours, Thu, Dec 3, 11:52 AM PST) and
  …"). **The push** (`offerReplyPush`, inbox kind `trade-offer`): when another team posts in an open row with a
  conflict, once per conversation per read (all its new posts in one), quoting them, naming the newest offer there and
  every other open offer with the same player, opening the grade; at most 3 a read (`MAX_REPLY_PUSHES`), the rest
  pending; never from the backfill or a capped read, never for a post over a day old; when the post is itself an offer
  or an inquiry that pushes, the conflict lines ride on that push instead; never also as League talk. Nothing is posted.

## Counters to Kyle's offers (Kyle, Dec 6 2026: "Counter-offer autopilot: ... a short reply for your one tap")
When the owner Kyle offered a trade in a DM answers with an offer of his own, the hourly read drafts one short reply
(accept, counter or decline) and pushes it with Approve / Reject; Approve sends it from Kyle's Slack as him
(`SLACK_SEND_TOKEN`, never 11 PM-8 AM PT), Reject sends nothing. One draft per counter; none for a group DM, a counter
Kyle has already answered, one over 48 hours old, or one read only in part that would otherwise be accepted. How it
grades: `docs/ARCHITECTURE.md` → `packages/autopilot` (the counter-offer autopilot).

## Every DM (Kyle, Dec 3 2026: "any dm that is sent to me should be read and analyzed")
His multiple-choice answers: **"Push + chat"** (the system's read in a push, and the full analysis in each Claude chat),
**"All but acks"**, **"Hourly, as now"**. The case that asked for it: 47 DMs to him from Nov 27 to Dec 3 brought 4 pushes
(1 offer, 3 League talk); Billy the Kid Sports Agency's buyout and Kuzma answers, Sam's "Have you had extension talks
on Kuz at all?", Indiana's Kuzma offer (answered before the read) and Noah's "Anyone interest you on my team for Kuzma?"
brought none. `@fa/planner` `nba/dm-reads.ts` (subpath `nba-dm-reads`; pure) and the worker's `lib/hawks-slack.ts`.
- **Which posts**: every new post in a DM or group DM with Kyle that is not his, at the hourly read, posted within the
  day (a backlog after a gap is no news), never from the backfill or a capped read. An offer, an inquiry and an answer
  with a conflict keep their own pushes; a conversation whose offer or inquiry pushes this read carries its poster's
  other new messages in that push ("Also from them, <time>: "…""). Everything else is `dmPush`.
- **One push per conversation and poster per read** (`dmGroups`; inbox kind `hawks-dm`), its messages quoted with the
  Pacific time (at most 4, the rest on the League tab), at most 5 a read (`MAX_DM_PUSHES`; the rest, and any push no
  channel took, wait for the next read, every post of it, for a day).
- **Acks** (`isAck`): a message whose words, without emoji and punctuation, are only "ok", "thanks", "sure thing",
  "gotcha", "sounds like a plan", "yup", a greeting and their kin is read and listed, never pushed: "Ok", "Thanks ",
  ":handshake:" are acks; "No", "Sent", "Shit" are not. An ack right after Kyle's own question or offer in the
  conversation is an answer ("Yup" to "Would you do…?") and pushes. A group of acks only pushes nothing.
- **The read** (templates over the parsed talk, no model): who (the team and owner; "(the commissioner)" for a Slack name
  with Commish or Commissioner; an agent from slack.json `notTeams` that say agent or agency); "<team> is asking you
  something" (a question mark or an asking start); the open trade talk with that team from the open offers list (the
  newest offer, its time, its conflicts); every one of Kyle's players named with the contracts board's call, the others
  with their team; names not matched (never guessed); League talk's lines (a target shopped, a need a sell fills); an
  agent naming one of Kyle's players with money or years in it ("If these are Kuzma's extension numbers, they go in
  front-office.json quotes"); the open commissioner questions its words touch (the ruleset's `disputed` and
  `ask-commissioner` provisions, by the words in `QUESTION_WORDS`: "buyout" or "stretch" → `buyouts`, "withhold" or
  "dead money" → `withheld-salary`, …; a provision without words there is never matched). It opens the Trades page's
  open offers when there is an open trade talk with that team, else the League tab filtered to the team.
- **In a chat ("Push + chat")**: every Claude chat on this repo starts by reading the DMs since the handoff's "DMs read
  through" time and gives each conversation the GM's full read (decision, why, downside, what would change it, a reply
  for Kyle to send or have sent on his say-so), then moves that time. The query (Supabase SQL, run without asking):
  ```sql
  with t as (select payload, fetched_at from snapshots where kind = 'hawks-league-talk' order by fetched_at desc limit 1)
  select (p->>'at')::timestamptz at time zone 'America/Los_Angeles' as pt, p->>'author' as author,
         (p->>'mine')::boolean as mine, p->'channel'->>'id' as conv, p->>'text' as text,
         t.fetched_at at time zone 'America/Los_Angeles' as talk_read
  from t, jsonb_array_elements(t.payload->'posts') p
  where p->>'kind' = 'dm' and (p->>'at')::timestamptz > '<DMs read through, as an ISO time>'::timestamptz
  order by conv, (p->>'at')::timestamptz;
  ```
  The talk is rebuilt at the hourly read; a DM after `talk_read` is read with the Slack connector (Kyle's DMs in the
  search, `after:` the day). Nothing is posted: a reply goes out only when Kyle says to send it (CLAUDE.md → Slack posts).
- **The daily GM session** (Kyle, Dec 8 2026: "lets do 1 and 3", 1 being "a scheduled Claude run each day that reads
  your DMs, handles replies and negotiations, and writes up rulings"; his cards "Morning, about 9:15 AM PT" and "One tap
  each, sent as you"; `docs/GM-SESSION.md`): each morning a scheduled Claude session does this chat read by itself from
  the later of "DMs read through" and the last session's `readThrough`, writes the GM's read of every conversation and
  drafts at most 5 replies. The worker checks each draft (a 1:1 DM, the post still unanswered and under 72 h, his voice,
  every player named; a trade reply graded and salary-checked, a counter that costs the other team more than 1 point a
  game refused) and puts it on his to-do as a `trade_propose` row (`payload.gm`), behind his Approve; his tap sends it
  as him, like a pitch. The GM desk on `/autopilot` shows the read; a chat after it starts from its `readThrough`.

## Trades in the feed (build B; Kyle, Dec 3 2026: "B: same-day refresh", "Button + auto on trades", "2 a day", "Only if it touches my offers")
The league map, every roster and payroll, the buyers and the ideas are read once a night; on Dec 3 the rosters and
payrolls were adjusted by hand all day after the day's trades. `apps/worker/src/lib/hawks-refresh.ts`.
- **What starts one**: a trade line of the site's feed (#woj-bombs, `*Trade* — A send X to B for Y`) that the hourly read
  has not seen, posted after the newest league map was read. The hourly read asks for a `league-refresh` read
  (`hawks-read`, the Hawks' Browserless slot): FODS's salaries, then the nightly sweep again without ESPN's news; about
  2-4 minutes (the nightly sweep took 90-211 s Nov 28-Dec 2) and 3-4 Browserless units.
- **No pitches** (the Dec 27 audit, BUG-021; the recommended answer): a refresh's sweep drafts no trade pitch; the
  night's sweep drafts the day's three.
- **When not**: on the first read after the build (the feed's trades are marked seen); in the hour before Kyle's first
  tip-off (the lineup run 30 minutes before it needs the slot; the newest Hawks plan's tip-offs); from 10:30 PM (the
  nightly salary read and sweep cover it); while a refresh is asked for or running; past **two automatic refreshes a
  Pacific day** (the site's button does not count): the trade then waits for the nightly sweep.
- **Fantrax's lag**: after the refresh, a trade whose sent player is still on the sending team's Fantrax roster
  (names compared without suffixes and accents; picks are not checked) gets one more refresh at a later hourly read
  (two per trade at most). Names on neither roster are not guessed: the trade counts as read.
- **The push** (kind `hawks-trade-refresh`): once per trade, after the first read that covers it (a refresh, the
  button's, or the nightly sweep), only when one of its teams is in an open row of the open offers list (Kyle's Done /
  Dead close a row), never for Kyle's own trade: the feed line, each open offer with that team (who offered what, when,
  whose move), and what the read found (on Fantrax, or not yet and when it is read again). A trade the day's two
  refreshes cannot cover pushes at once, saying tonight's sweep reads it. It opens the Trades page's open offers.
- **On the site**: the Trades page's "Rosters and payrolls" card: the map's read time, **Refresh rosters and
  payrolls** (`requestHawksRead` with kind `league-refresh`), today's automatic count and the last five trades with what
  became of each.

## Offers that close themselves (Kyle, Dec 3 2026: "Offers close themselves", "Mine + others' trades", "Push if not my trade")
On Dec 3 four Thybulle rows were closed by hand after the Boston trade. `@fa/planner` `feedCloses` / `feedClosePush`,
`apps/worker/src/lib/hawks-refresh.ts` `planFeedCloses`, run by the hourly read with build B's step (`autoRefresh`).
- **What closes**: each feed trade once (the `hawks-refresh` state marks it `offers`), against the open rows whose
  newest offer came before the trade and names a player it moved (either side, any version; names compared without
  accents, suffixes or case; picks are not checked). Kyle's own trade: the partner's row **Done**, every other such row
  **Dead**; another team's trade: such a row **Dead** (the player Kyle asked for went elsewhere). A trade with the
  partner that moved nobody in the offer leaves the row open. Each row closes once, by the first trade.
- **The record**: `settings.offerCloses` as Kyle's Done / Dead (`recordOfferClose`), actor `auto:feed-trade`, the trade
  in `note` ("the trade of <time>: <line>"); it holds while the row's newest offer is the one closed. A newer offer
  opens the row again; **Reopen** on the site removes it and the next read leaves it open (the trade is marked done).
  A close that could not be recorded unmarks its trade, so the next read tries again.
- **The push** (kind `hawks-trade-refresh`, once): only when another team's trade closed a row: the feed line, each
  closed offer with the player who moved, any other open offer with a team in that trade, "Reopen on the Trades page
  undoes it". None for Kyle's own trades and none for trades in the feed before build B's first read; the trade's
  refresh push then does not follow.
- **On the site**: a closed row says "Closed by the trade of …" under its Reopen.

## Summer dates (build F; Kyle, Dec 5 2026: "Cap tab + pushes")
A new post in the league's channels (announcements, #general, the "other" channels such as #payroll-updates and
#questions-or-commish-help; never a DM, the trade block, the agents, the deal and roster feeds or Kyle's own) that names
a step of the summer plan (options / QO, renounce / cap hold, free agency / RFA / UFA, re-sign / Bird rights, the rookie
draft / lottery, offseason / summer) and a date ("June 28", "Jun. 25th", "6/28") is one push, group "intel", kind
`summer-date`, to the Cap tab's #summer: the post quoted, the date, the step of Kyle's plan it dates and the room after
it (`@fa/planner` `nba/summer-dates.ts`; the plan as the Cap tab shows it, `currentSummerPlan`). Once per post, at most
`MAX_SUMMER_PUSHES` (2) a read, the rest at the next read; never from the backfill or a capped read; never also as
League talk. Words and dates by fixed rules: a step word without a date, or a date without one, pushes nothing. Nothing
is posted. Detail: `docs/OFFSEASON-PLANNER.md` → Summer 2027 in order.

## On the site (League tab, `apps/web/lib/league-talk.ts`, `components/LeagueTalk.tsx`)
- **League talk**: the read time and counts; a table of the teams heard from (says, deals, posts, DMs, last post; a
  team filter links to its posts); the posts themselves, newest first, each with its kind, team, text, link into Slack,
  the parsed tags, and the Trade Desk's best open idea with that team (one getting a player the post shops first) with
  **Grade** and **👍**.
- **👍** (`likeTalkPost`): one by-hand `trade_propose` row (the to-do's Done / Skip) carrying the Slack reply
  (`slackDraft`), the WordPress post (`draft`), the post it answers and the instruction ("send the reply yourself; once
  agreed, post the WordPress draft and make the trade on Fantrax"). The same idea on the same day is one row; a liked
  idea shows "reply drafted". No thumbs-down on a post: posts are facts, not suggestions.
- **The map's "Says" column** and the ideas' "they are shopping X" / "they want G" tags come from the same talk.
- **Before the token**: the League tab says Slack is not read yet and where the token goes; everything else stands.

## The baseball league's workspace (Kyle, Dec 9 2026: "im in the slack for the baseball league just dont have my team yet", then "yes")
A separate Slack workspace ("AAA", commissioner Justin of the Memphis Redbirds) from The Dynasty Association. Kyle is a
member but has no team yet. Its read is **apart from the Hawks' in every way**: its own token, task, snapshots and
pushes; the Hawks' read, DM reads, offers and the claude.ai Slack connector all stay on The Dynasty Association.
- **Who reads**: the `baseball-slack` task (`apps/worker/src/trigger/baseball-slack.ts`, micro, 3 minutes at most) with
  `SLACK_BASEBALL_USER_TOKEN` (the "Baseball league reader" app, read scopes plus `pins:read`; SETUP §16). It has **no
  schedule**: each hourly `hawks-slack` run starts it (one per hour, an idempotency key on the hour) when the variable is
  set, so the free plan's schedule count is unchanged. A Hawks read never waits on it or fails with it.
- **Which workspace**: `auth.test` names the token's workspace first. A token for The Dynasty Association, or for any
  workspace other than `leagues/baseball/slack.json` `workspace`, is refused before anything is read or stored.
- **What it reads** (`apps/worker/src/lib/baseball-slack.ts`): the same `search.messages` `after:<day>` paging as the
  Hawks' read (everything Kyle's token can see, public channels he has not joined included); `conversations.list` (each
  channel's topic and purpose) and `users.list` (admins and owners); the pins of every channel once a Pacific day. The
  first read backfills 90 days.
- **Stored** (snapshots with no league, since the league is not registered): `baseball-slack-messages` (the new messages,
  directories, pins, whose token), `baseball-slack-digest` (the read below, 120 days), `baseball-slack-pushed`.
- **The read** (`@fa/planner` `mlb/league-slack.ts`, subpath `mlb-league-slack`; fixed rules, no model): the
  commissioner(s) (`slack.json`, else the workspace's admins and owners), every link to Fantrax (with its league id), FODS
  and documents (Google Docs and Sheets, Drive, PDFs), and the posts worth a look, tagged: a DM to Kyle; about him (a tag
  of him, or his team's words: `myTeam`, for now Gwinnett, the league's one opening); a commissioner's ruling; a dated
  deadline; a new owner or team changing hands; an announcement to the channel; a rules document; a platform link (only
  the first time that link is seen). Kyle's own posts and bots' posts are read, never pushed.
- **Pushes** (group `intel`, kind `baseball-slack`, no league): the backfill sends **one** summary ("Baseball Slack:
  first read done": the channels, the commissioner, the Fantrax league id, the pins, documents linked, counts of what is
  worth a look, the dated deadlines) and marks them all seen; after that, each new tagged post under 24 hours old is pushed once,
  at most 4 a read, DMs and posts about him first. A push no channel took is tried again at the next read. A read cut
  short by Slack's page cap pushes nothing that hour.
- **Rules intake**: the digest is what a Claude session reads to fill `leagues/baseball/intake.json` (docs/LEAGUE-INTAKE.md),
  quoting each post word for word; nothing fills it by itself.
- **Never**: a post, a reaction, a DM, joining a channel. The token has no write scope.
- **Gwinnett's trade pitches** (Kyle, Dec 11 2026, his card "Slack DM as you"; `docs/BASEBALL-TRADE-AGENT.md`): the one
  thing ever sent in this workspace. Each pitch he approves goes as a DM from him with a separate send-only app
  (`SLACK_BASEBALL_SEND_TOKEN`, SETUP §17), never with the read token. The hourly read hands every stored message to the
  trade agent's tracker first (`readBaseballSlack` `talks`): an answer to a pitch is pushed as such ("Durham Bulls says
  yes on your trade pitch") and the read's own DM push skips that post.

## Unverified until the first real read
- The `search.messages` paging block's name (`paging.pages` is read first, `pagination.page_count` second) and whether
  DMs come back with `channel.name` set: the first read's `slack-messages` snapshot shows both.
- Whether the workspace lets Kyle install an app himself or needs Memphis's approval (SETUP §11 says what to do).
- The owners' display names beyond the six seen on Oct 28 (Portland, Detroit, Denver, Washington, two Lakers owners
  and "Dave"): the League tab lists every poster not matched, for `slack.json`. On Nov 5 2026 the six left (30 days)
  were settled by Kyle (above).

## Sources
- Slack Web API: `search.messages`, `conversations.list`, `users.list`, `auth.test`, `pins.list` (api.slack.com/methods); the May 29 2025 rate
  limit change for non-Marketplace apps (api.slack.com/changelog).
- The Dynasty Association's workspace as read through Kyle's connector on Oct 28 2026 (`fixtures/hawks/slack/
  tradeblock-2026-10-28.json`: the six `#tradeblock` posts then visible, emails removed, ids replaced).
- The charter, `docs/HAWKS-FRONT-OFFICE.md` (League Intelligence monitors Slack; Operations drafts, Kyle posts).
