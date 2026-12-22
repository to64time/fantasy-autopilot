/**
 * The FODS browser connector for the Hawks (docs/FODS-CONNECTOR.md, docs/fods-survey.md).
 * Reads: the Lineup page (roster, slots, locks, IL flags) and the tonight-games feed.
 * Writes: the daily lineup, through the one allowed path, confirmed only from a re-read.
 */
export * from "./browser";
export * from "./cookie-browser";
export * from "./lineup-page";
export * from "./roster";
export * from "./lineup";
export * from "./tonight";
export * from "./urls";
export * from "./cap-page";
export * from "./remote-browser";
export * from "./cap-read";
export * from "./pick-ledger";
export * from "./gleague";
export * from "./fa-offer";
export * from "./baseball";
export * from "./baseball-lineup";
export * from "./baseball-roster-moves";
export * from "./baseball-players";
export * from "./baseball-moves";
