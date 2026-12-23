/**
 * Every button's server action by the name its form posts to (`/api/act/<name>`, lib/act.ts). The names are the
 * functions' own, so a form says which one it runs; `act-registry.test.ts` checks each actions file's exports are all
 * here. The sign-in form stays a server action (it runs before there is a session to check).
 */
import { clearFinding, decideMove, markInboxRead, requestHawksRead, resolveExceptionFromSite, sendTestPush, turnOffDevice, undoDoneMove } from "@/app/actions";
import { dislikeBrainstormAction, likeBrainstormAction } from "@/app/l/[league]/brainstorm/actions";
import { resumeAutopilot, stopAutopilot } from "@/app/autopilot/actions";
import { saveDpe, saveHoldChoice } from "@/app/l/[league]/cap/actions";
import { askMemphisAction, saveDeskDecision } from "@/app/l/[league]/admin/actions";
import { dislikeLeagueTradeIdea, likeFreeAgentAction, likeLeagueTradeIdea, likeTalkPostAction } from "@/app/l/[league]/league/actions";
import { pickUpPlayer, saveOwnLineup } from "@/app/l/[league]/lineup/actions";
import { addScan, changeScan, pauseMoves, saveLadder, saveLeagueSettings, saveNotifications, savePreferences, unpauseMoves } from "@/app/l/[league]/settings/actions";
import { answerTradeOffer, closeOfferAction, dislikeTradeIdea, likeTradeIdea, proposeBuiltTrade } from "@/app/l/[league]/trades/actions";
import type { FormAction } from "./act";

export const FORM_ACTIONS = {
  decideMove,
  undoDoneMove,
  requestHawksRead,
  clearFinding,
  resolveExceptionFromSite,
  markInboxRead,
  sendTestPush,
  turnOffDevice,
  likeTradeIdea,
  dislikeTradeIdea,
  answerTradeOffer,
  proposeBuiltTrade,
  closeOfferAction,
  saveOwnLineup,
  pickUpPlayer,
  likeBrainstormAction,
  dislikeBrainstormAction,
  saveLeagueSettings,
  saveLadder,
  pauseMoves,
  unpauseMoves,
  savePreferences,
  addScan,
  changeScan,
  saveNotifications,
  likeLeagueTradeIdea,
  dislikeLeagueTradeIdea,
  likeFreeAgentAction,
  likeTalkPostAction,
  saveDpe,
  saveHoldChoice,
  stopAutopilot,
  resumeAutopilot,
  saveDeskDecision,
  askMemphisAction,
} satisfies Record<string, FormAction>;

export type FormActionName = keyof typeof FORM_ACTIONS;
