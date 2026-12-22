# MLB data sources (the baseball dynasty league)

Hard rule 5: free sources only, their terms checked and written down (`@fa/ingest` `SOURCES`). Checked Dec 8 2026.

| Source | What | Terms | Reached from |
|---|---|---|---|
| **Lahman Baseball Database** (`SOURCES.lahmanRData`) | Every MLB season 1871-2025: batting, pitching, people (birth dates), appearances by position, teams (park factors). Lahman 14.0 of Feb 11 2026, as the Lahman R package ships it (xz-compressed `.RData`). | **CC BY-SA 3.0** (Sean Lahman / SABR: "This work is licensed under a Creative Commons Attribution-ShareAlike 3.0 Unported License"); the R package is GPL. Attribution: "Lahman Baseball Database, Sean Lahman, SABR". Kyle's use is personal; anything derived and shared would carry the same licence. | raw.githubusercontent.com (any cloud session) |
| **Chadwick Bureau register** (`SOURCES.chadwickRegister`) | The id crosswalk: MLBAM, Baseball-Reference (= Lahman's ids for modern players), Retrosheet, FanGraphs; birth dates of minor leaguers. | **Open Data Commons Attribution 1.0** | raw.githubusercontent.com |
| **MLB Stats API** (`SOURCES.mlbStatsApi`) | The current season, majors and minors (Lahman has no 2026 until its winter release, about Jan-Feb 2027). | MLB Advanced Media's notice (gdx.mlb.com/components/copyright.txt): **"Only individual, non-commercial, non-bulk use of the Materials is permitted"**. Kyle's personal fantasy use at a few requests a day fits; a bulk pull of past minor-league seasons is a question for Kyle (asked in the projection thread). | The open-internet cloud environment ("fantasy-autopilot", the project's default since Dec 8 2026) and Trigger.dev; not the built-in one |
| **ESPN's MLB injury list** (`SOURCES.espnMlbInjuriesLive`) | Who is hurt now in MLB with ESPN's status (day-to-day, the injured lists, out), the injury, an expected return and its notes, offseason surgeries included: what MLB's own transactions do not carry. Gwinnett's news watch reads it each read (`docs/BASEBALL-NEWS.md`). | ESPN's site API, undocumented; Disney's terms bar automated access, which **Kyle accepted** for his personal use (Oct 20 and Oct 24 2026) and for this read (his card Dec 16 2026, **"Yes, add ESPN's notes"**). | Only the Browserless browser from Trigger.dev, in the news watch's one connection (`site.web.api.espn.com` the other address) |

Out: Baseball-Reference and FanGraphs pages (their terms bar scraping), Retrosheet (blocked from the built-in
environment; free with its notice, if ever needed for game logs).

## Reading them
- `pnpm mlb:history` downloads the Lahman tables into `data/raw/mlb/lahman` (gitignored) with each file's SHA-256 in
  `manifest.json`; `--check` re-reads them. Reading needs `xz` (Linux and macOS have it).
- `@fa/ingest` `readRData` (a pure-TS reader of R's serialization: data frames, factors, Dates, ALTREP sequences),
  `lahmanSeasonLines` (stints summed in order, positions from Appearances), `lahmanPeople`; `@fa/backtest`
  `loadLahman(dir, fromSeason)` does the files and the xz.
- The canonical line (`packages/ingest/src/mlb/lines.ts`): batting `b_g b_pa b_ab b_h b_1b b_2b b_3b b_hr b_r b_rbi b_sb
  b_cs b_bb b_ibb b_so b_hbp b_sh b_sf b_gidp`; pitching `p_g p_gs p_gf p_w p_l p_sv p_cg p_sho p_outs p_bf p_h p_r p_er
  p_hr p_bb p_ibb p_so p_hbp p_wp p_bk` (holds `p_hld` and quality starts `p_qs` only from a source that has them:
  Lahman has neither). `b_bb` includes intentional walks. Age is the baseball age, on June 30.
- Check run (Dec 8 2026): 118,184 season lines 1871-2025; 2025 has 1,470 batting lines, 873 pitching lines and 5,650
  home runs, the same as the teams' total.

The projections built on these are the projection thread's ("Build the baseball projection model"): it keeps these
stat keys as the contract between its outputs and the league's scoring.
