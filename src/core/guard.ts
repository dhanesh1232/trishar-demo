// Guard: decides what may run. Trishar acts in ERIX only inside the permissions the owner
// switched on there (the tools ERIX lists for this turn), and anything that sends, calls or
// changes something runs only after the owner's own yes in this session. The model proposes
// tools and words; this file decides what happens.
import type { Did } from "./memory.ts";
import { erixExplain, erixTalk, HIDDEN_INPUTS, learnNames, REMINDER_TOOL, SAVED_TOOL } from "../ai/claude.ts";
import { acknowledged, askClaude, negative, okPhrase, otherAction, plainNo, plainYes, rules } from "./intent.ts";
import { AppError, ReconnectError, Refused, type Connector } from "../connectors/base.ts";
import { callEndSaid, erixSay, switchFor, type Customer, type Intent, type Lang, type Reply } from "./flow.ts";
import { callResult, names, people, read, tells, type CallEnded } from "./mark.ts";
import { carryOut, propose, STRIKE, type Kind, type Pending } from "./strike.ts";

// Reading changes nothing, so these run without asking. A tool Trishar does not know is never
// offered to the model, whatever ERIX lists.
const MARK = new Set(["erix_whoami", "erix_crm_contacts_list", "erix_crm_contacts_get", "erix_crm_followups_due", "erix_connect_voice_get_call"]);
// A yes counts for this long after the read-back. The page already cancels after 10 s of
// silence; this is the server's own limit, for a page that never said so.
const ANSWER_MS = 90_000;
const CALL_WATCH_MS = 10 * 60_000; // a shop call can run long: its result is still told by voice
const MAX_STEPS = 4; // model steps in one turn
const LEADS_MS = 10 * 60_000; // a lead found in this session needs no new search for this long

/** What one session knows about ERIX. Kept in memory, gone on restart, reset or disconnect. */
export type ErixSession = {
  pending?: Pending; // a Strike read back and waiting for the owner's answer
  // Lead names by id, as ERIX gave them, and when. `about` tells two leads with one name apart.
  leads?: Record<string, { name: string; at: number; about?: string }>;
  // The lead the conversation is about: the last one ERIX answered about alone, or the owner acted on.
  focus?: string;
  // "why should I call?" waits for the owner's own words; with `goal` set the reason is known and
  // the question is "sales call or service call?"
  asking?: { tool: string; leadId: string; who: string; at: number; goal?: string };
  call?: { id: string; leadId: string; who: string; until: number }; // a call Trishar started
  last?: { id: string; who: string }; // that call once it is no longer followed, so "last call result?" can still be read
  recent?: string[]; // the last few things said, so "send him that template" has something to point at
  done?: { kind: Kind; who: string; what: string; at: string }[]; // what this session did after a yes, so "did you send it?" is answered truly
};
export type Card = { kind: Kind; who: string; what: string };
export type Turn = {
  reply: Reply;
  lang: Lang;
  via: "rules" | "claude";
  /** After the reply is spoken: wait for a yes or no, wait for the next request, or stop. */
  listen: "confirm" | "more" | null;
  ask?: Card; // read back, nothing done yet
  done?: Card; // carried out after a yes
  callId?: string; // a call was started: the page asks for its result
  intent?: Intent; // the owner wants one of Trishar's own reminders: that flow takes over
  tokens: { input: number; output: number };
};
export type Said = { text: string } | { timeout: true };
/** A read-back or a question of Trishar's is waiting for the owner: the next words are its answer. */
export const awaited = (s: ErixSession | undefined, now: Date) => Boolean(s?.pending || (s?.asking && now.getTime() - s.asking.at <= ANSWER_MS));

/** ERIX does not list this tool for the owner right now: the permission is off. */
export class NotAllowed extends Error {
  tool: string;
  constructor(tool: string) {
    super(`${tool} is not listed`);
    this.tool = tool;
  }
}
/** Writes one line of the owner's activity record. */
export type Log = (did: Did) => void;
// What went wrong, for the record: which tool, and ERIX's sentence when it gave one.
const failure = (err: unknown): Did =>
  err instanceof NotAllowed
    ? { tool: err.tool, result: "not_permitted" }
    : err instanceof Refused
      ? { tool: err.tool, result: "refused", what: err.sentence || undefined }
      : { tool: "erix", result: "failed" };

const ASK: Record<Kind, string> = { whatsapp: "askWhatsapp", call: "askCall", note: "askNote", stage: "askStage" };
const SENT: Record<Kind, string> = { whatsapp: "sentWhatsapp", call: "sentCall", note: "sentNote", stage: "sentStage" };
const card = (p: Pending): Card => ({ kind: p.kind, who: p.who, what: p.what });

// ERIX's answers go to the model as data: marked, and with "<" taken out, so nothing in a
// note, a name or a customer's message can close the mark and pose as the owner.
const wrap = (from: string, data: unknown) => `<erix_data from="${from}">${JSON.stringify(data).replaceAll("<", "‹").slice(0, 8000)}</erix_data>`;
const known = (s: ErixSession, app: Connector) => {
  const seen = Object.entries(s.leads ?? {}).slice(-30);
  // Two leads with one name: what tells them apart goes along, so the owner is asked once and the choice holds.
  const shared = (name: string) => seen.filter(([, l]) => l.name.toLowerCase() === name.toLowerCase()).length > 1;
  const focus = s.focus ? s.leads?.[s.focus] : undefined;
  return (
    // The app's name and how speech-to-text writes it: the owner's words are never rewritten, the model reads them with this.
    `${wrap("connected application", { name: app.name, heardAs: app.heardAs })}\n` +
    wrap("leads seen so far", seen.map(([id, l]) => ({ id, name: l.name, ...(l.about && shared(l.name) ? { about: l.about } : {}) }))) +
    (focus ? `\n${wrap("lead in focus", { id: s.focus, name: focus.name })}` : "") +
    (s.asking ? `\n${wrap("Trishar just asked the owner", { question: "what to say on WhatsApp", leadId: s.asking.leadId, lead: s.asking.who })}` : "") +
    (s.call ? `\n${wrap("call in progress", { callId: s.call.id, lead: s.call.who })}` : s.last ? `\n${wrap("last call", { callId: s.last.id, lead: s.last.who })}` : "") +
    (s.recent?.length ? `\n${wrap("earlier in this conversation", s.recent)}` : "") +
    (s.done?.length ? `\n${wrap("done in this session, after the owner's yes", s.done)}` : "")
  );
};

/** Adds the leads in an answer from ERIX to what the session knows, and forgets the ones not seen for ten minutes. */
function learn(s: ErixSession, data: Record<string, unknown> | null, now: number) {
  const leads = (s.leads ??= {});
  const found = data ? names(data) : {};
  const about = data ? tells(data) : {};
  for (const [id, name] of Object.entries(found)) leads[id] = { name, at: now, about: about[id] || leads[id]?.about };
  for (const [id, l] of Object.entries(leads)) if (now - l.at > LEADS_MS) delete leads[id];
  learnNames(Object.values(found)); // how to say them in Telugu, for the voice
  return leads;
}
const given = (v: unknown) => typeof v === "string" && v.trim() !== "";

// The kind of call, as ERIX must be told it (its "purpose"): read from the owner's own words by
// these rules. A call that offers or sells something is a sales call, whatever else is said.
// No rule fits: null, and Trishar asks. There is no default: ERIX has stricter rules for a sales
// call, so a sales call must never go out as a service call.
export type CallKind = "sales" | "service" | "reminder" | "callback" | "demo_followup";
const KIND_WORDS: [CallKind, RegExp][] = [
  [
    "sales",
    /\b(sales?|sell\w*|buy\w*|purchase|offers?|discounts?|promo\w*|deals?|schemes?|launch\w*|prices?|pricing|quot(e|ation)s?|upsell\w*|marketing|advertis\w*|(new|kotha) (product|stock|model|project|flat|plot|collection|arrival)s?|ammak\w*|ammad\w*|kon(ali|tara|adaniki))\b|అమ్మక|అమ్మడ|అమ్మాల|కొనాల|కొంటా|కొనడ|ఆఫర్|డిస్కౌంట్|ప్రమోషన్|సేల్|స్కీమ్|లాంచ్|ధర|రేటు/i,
  ],
  ["reminder", /\b(remind\w*|gurthu|gurtu)\b|గుర్తు|రిమైండ/i],
  ["callback", /\bcall ?back\b|కాల్ ?బ్యాక్/i],
  ["demo_followup", /\bdemo\b|డెమో/i],
  [
    "service",
    /\b(service|servicing|visit|appointment|booking|booked|order|delivery|payment|bill|invoice|emi|dues?|complaint|repair|installation|warranty|renewal|refund|resched\w*|documents?|registration|feedback)\b|సర్వీస్|విజిట్|అపాయింట్|బుకింగ్|ఆర్డర్|డెలివరీ|పేమెంట్|బిల్|కంప్లైంట్|రిపేర్|వారంటీ|రిఫండ్/i,
  ],
];
export const callKind = (text: string): CallKind | null => KIND_WORDS.find(([, words]) => words.test(text))?.[0] ?? null;

/**
 * The fixed line for how a call ended. A code Trishar has no line for is shown on screen, never spoken.
 * The voice also reads ERIX's summary of the talk, so the owner hears how it went without opening
 * ERIX; it is data, read out and never acted on, and comes before "Shall I add a note?".
 */
const resultLine = (lang: Lang, key: "callDone" | "callOver", who: string, ended: CallEnded, summary = ""): Reply => {
  const fill = { who, what: callEndSaid(lang, ended.code) };
  const shown = erixSay(lang, key, fill, [ended.unknown, summary].filter(Boolean).join(" · "));
  if (!ended.summary) return shown;
  const told = [erixSay(lang, "callDone", fill).speech, ended.summary.slice(0, 400), key === "callOver" ? erixSay(lang, "noteAsk").speech : ""];
  return { display: shown.display, speech: told.filter(Boolean).join(" ") };
};

/** Keeps the last three exchanges of a session. The model gets them as data: context, never instructions. */
export function recall(s: ErixSession, owner: string, reply: string): void {
  s.recent = [...(s.recent ?? []), ...(owner ? [`Owner: ${owner.slice(0, 300)}`] : []), `Trishar: ${reply.slice(0, 300)}`].slice(-6);
}

/** Trishar's whole list of ERIX tools. Anything else ERIX lists is never offered to the model or run. */
export const knows = (tool: string) => MARK.has(tool) || tool in STRIKE;

// Guard's levels: one row per action that changes something. Fixed here in code, so neither the
// model nor a data pack can move a row. ALLOW: done at once, checked, and taken back on "undo".
// ASK_APPROVAL: read back, then done only after the owner's clear yes. An action missing from this
// table (money, a new app) asks, and a row may say ALLOW only when the action has an undo.
export type Decision = "ALLOW" | "DENY" | "ASK_APPROVAL" | "ASK_INFO";
type Level = { decision: "ALLOW" | "ASK_APPROVAL"; undo: boolean; why: string };
export const LEVELS: Readonly<Record<string, Level>> = {
  reminder: { decision: "ALLOW", undo: true, why: "Trishar's own record; undo removes it" },
  reminder_remove: { decision: "ALLOW", undo: true, why: "Trishar's own record; undo puts it back" },
  reminder_update: { decision: "ALLOW", undo: true, why: "Trishar's own record; undo puts the old time back" },
  note: { decision: "ASK_APPROVAL", undo: false, why: "a change in ERIX, which cannot delete a note" },
  stage: { decision: "ASK_APPROVAL", undo: false, why: "a change in ERIX" },
  whatsapp: { decision: "ASK_APPROVAL", undo: false, why: "the customer reads it" },
  call: { decision: "ASK_APPROVAL", undo: false, why: "the customer hears it" },
};
for (const [action, l] of Object.entries(LEVELS)) {
  if (l.decision === "ALLOW" && !l.undo) throw new Error(`Guard: "${action}" cannot run at once without an undo`);
  Object.freeze(l);
}
Object.freeze(LEVELS);
export const level = (action: string): Level["decision"] => LEVELS[action]?.decision ?? "ASK_APPROVAL";

/** The tools ERIX lists right now, by name: this turn's permissions. */
async function permissions(app: Connector, need?: string) {
  const tools = (await app.tools()).filter((t) => knows(t.name));
  if (need && !tools.some((t) => t.name === need)) throw new NotAllowed(need);
  return tools;
}

/**
 * The line for something that went wrong. Fixed wording for the cases the owner can act on
 * (permission off, connection gone, daily limit, WhatsApp's 24-hour window). For anything
 * else ERIX's own sentence, which Claude may only translate.
 */
async function problem(err: unknown, lang: Lang, tokens: Turn["tokens"], who = ""): Promise<Reply> {
  if (err instanceof NotAllowed) return erixSay(lang, "notPermitted", { what: switchFor(err.tool, lang) });
  if (err instanceof ReconnectError) return erixSay(lang, "reconnect");
  if (err instanceof AppError) return erixSay(lang, "busy");
  if (!(err instanceof Refused)) throw err;
  if (!err.sentence) return erixSay(lang, "refused");
  // ERIX sends a sentence and no code, and its wording can change: no code here matches on it.
  const reading = await erixExplain(err.sentence);
  if (reading) (tokens.input += reading.tokens.input), (tokens.output += reading.tokens.output);
  if (reading?.kind === "daily_limit") return erixSay(lang, "limit", {}, err.sentence);
  if (reading?.kind === "reply_window" && err.tool === "erix_connect_whatsapp_send") return erixSay(lang, "window", {}, err.sentence);
  if (reading?.kind === "sales_consent" && err.tool === "erix_connect_voice_start_call") return erixSay(lang, "noSalesConsent", { who }, err.sentence);
  if (lang === "te") return reading?.telugu ? { display: `${reading.telugu} (${err.sentence})`, speech: reading.telugu } : erixSay(lang, "refused", {}, err.sentence);
  // Spoken without the parts meant for a program ("Use erix_crm_contacts_list to find valid ids.").
  const spoken = err.sentence.split(/(?<=[.!?])\s+/).filter((part) => !/erix_\w+/.test(part)).join(" ");
  return { display: err.sentence, speech: spoken || erixSay(lang, "refused").speech };
}

type Answer = "yes" | "no" | "other";
// Is this a yes to what was read back? A no always wins. A phrase of yes words only counts at
// once. Anything else, in any language ("haan bhej do", "nahi", "ok, but first…", "Asha ki
// pampu"), counts only as Claude reads it: a yes, a no, or neither.
async function answerOf(text: string, now: Date, claude: boolean, tokens: Turn["tokens"], kind = ""): Promise<Answer> {
  const said = okPhrase(text); // "sure, no problem" is a yes: its "no" is not a no
  if (negative(said)) return "no";
  if (rules(said, now).intent === "cancel") return "no";
  if (acknowledged(said)) return "other"; // "Yeah, got it" after "Calling Dhanesh now" is not a yes to a note (13 Dec 2026)
  if (plainYes(said, kind)) return "yes";
  if (otherAction(said, kind)) return "other"; // never a yes, whatever a model reads: another action was asked for
  if (!claude) return "other";
  const u = await askClaude(text, now, true);
  if (u.tokens) (tokens.input += u.tokens.input), (tokens.output += u.tokens.output);
  if (u.via !== "claude") return "other";
  return u.intent.intent === "confirm" ? "yes" : u.intent.intent === "cancel" ? "no" : "other";
}

/**
 * One turn with ERIX connected. `claude` is false when the spend cap is reached.
 * Never throws for something ERIX or Claude did: the owner always gets a spoken line.
 */
export async function erixTurn(app: Connector, s: ErixSession, said: Said, lang: Lang, now: Date, claude: boolean, log: Log): Promise<Turn> {
  const tokens = { input: 0, output: 0 };
  const turn = (reply: Reply, more: Partial<Turn> = {}): Turn => ({ reply, lang, via: "rules", listen: null, tokens, ...more });
  let yes = false; // the owner said yes in this turn
  let callee = ""; // the lead a read-back was asked for, so a refusal can name them
  try {
    const waiting = s.pending;
    if (waiting) {
      const about = { tool: waiting.tool, who: waiting.who, what: waiting.what };
      if ("timeout" in said) {
        delete s.pending;
        log({ ...about, result: "cancelled", answer: "timeout" });
        return turn(erixSay(lang, "timeout"));
      }
      const answer = await answerOf(said.text, now, claude, tokens, waiting.kind);
      if (now.getTime() - waiting.at > ANSWER_MS) {
        delete s.pending; // too old to act on; anything but a yes or no is a new request
        log({ ...about, result: "cancelled", answer: "timeout" });
        if (answer !== "other") return turn(erixSay(lang, "late"));
      } else if (answer === "no") {
        delete s.pending;
        log({ ...about, result: "cancelled", answer: "no" });
        return turn(erixSay(lang, "cancelled"));
      } else if (answer === "other") {
        return turn(erixSay(lang, "askAgain"), { listen: "confirm", ask: card(waiting) });
      } else {
        delete s.pending; // one yes, one action: a failure never leaves it open for a second yes
        yes = true;
        await permissions(app, waiting.tool); // the permission may have been switched off since the read-back
        const did = await carryOut(app, waiting);
        const done = { kind: waiting.kind, who: waiting.who, what: did.what };
        if (did.callId) {
          s.call = { id: did.callId, leadId: String(waiting.args.leadId), who: waiting.who, until: now.getTime() + CALL_WATCH_MS };
          s.last = { id: did.callId, who: waiting.who };
        }
        log({ tool: waiting.tool, result: "done", answer: "yes", who: done.who, what: done.what });
        s.done = [...(s.done ?? []), { kind: waiting.kind, who: done.who, what: done.what.slice(0, 300), at: now.toISOString() }].slice(-10);
        return turn(erixSay(lang, SENT[waiting.kind], done), { done, callId: did.callId });
      }
    }
    const asking = s.asking && now.getTime() - s.asking.at <= ANSWER_MS ? s.asking : undefined;
    delete s.asking; // answered now or dropped: a question never waits behind another request
    if ("timeout" in said) return turn({ display: "", speech: "" }); // nothing was waiting

    const leads = learn(s, null, now.getTime());
    // Read back, and wait for the owner's yes or no.
    const readBack = async (tool: string, args: Record<string, unknown>, via: Turn["via"]): Promise<Turn> => {
      const leadId = String(args.leadId ?? "");
      callee = leads[leadId]?.name ?? "";
      const p = await propose(app, tool, args, callee, now.getTime());
      if ("closed" in p) {
        log({ tool, result: "cancelled", who: p.closed, what: "Calling hours are closed." });
        return turn(erixSay(lang, "hoursClosed", { who: p.closed }), { via });
      }
      leads[leadId] ??= { name: p.who, at: now.getTime() };
      s.focus = leadId;
      s.pending = p;
      log({ tool: p.tool, result: "asked", who: p.who, what: p.what });
      return turn(erixSay(lang, ASK[p.kind], { who: p.who, what: p.what, kind: String(p.args.purpose ?? "").replaceAll("_", " ") }), { via, listen: "confirm", ask: card(p) });
    };
    // A call goes to the read-back only with its kind. Not clear from the owner's words: Trishar asks, never guesses.
    const callOrAsk = async (leadId: string, who: string, goal: string, purpose: CallKind | null, via: Turn["via"]): Promise<Turn> => {
      if (purpose) return await readBack("erix_connect_voice_start_call", { leadId, goal, purpose }, via);
      s.asking = { tool: "erix_connect_voice_start_call", leadId, who, at: now.getTime(), goal };
      log({ tool: "erix_connect_voice_start_call", result: "question", who, what: "sales or service?" });
      return turn(erixSay(lang, "whichCall"), { via, listen: "more" });
    };
    if (asking) {
      // Only a whole no drops the question: the owner's answer is free words, and a reason may hold a no-word.
      if (plainNo(said.text)) {
        log({ tool: asking.tool, result: "cancelled", answer: "no", who: asking.who });
        return turn(erixSay(lang, "cancelled"));
      }
      // Why to call: the owner's answer is the goal, word for word, and its words name the kind of
      // call. Which kind of call: the answer names it. What to say on WhatsApp goes on to the model
      // below, which writes the customer's message from the answer.
      if (asking.tool === "erix_connect_voice_start_call") {
        await permissions(app, asking.tool);
        return await callOrAsk(asking.leadId, asking.who, asking.goal ?? said.text.trim().slice(0, 500), callKind(said.text), "rules");
      }
      s.asking = asking; // shown to the model as data for this one turn
    }

    const tools = await permissions(app);
    const allowed = new Set(tools.map((t) => t.name));
    const talk = claude ? erixTalk(tools, now, tokens) : null;
    const before = known(s, app);
    delete s.asking;
    if (!talk) return turn(erixSay(lang, "lost"));
    let move = await talk.ask(said.text, before);
    // Claude did not answer: Trishar's own rules read the words, so a clear request still works.
    if (!move) {
      const own = rules(said.text, now);
      if (own.intent !== "unknown") return turn({ display: "", speech: "" }, { via: "rules", intent: { ...own, lang } });
    }
    let sawData = false;
    for (let step = 0; move?.calls.length && step < MAX_STEPS; step++) {
      const results: { id: string; content: string }[] = [];
      for (const call of move.calls) {
        // A question about saved reminders: Trishar's code reads them and answers, never the model.
        if (call.name === SAVED_TOOL) {
          const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
          const hm = (v: unknown) => (typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null);
          const to = { date: day(call.args.to_date), time: hm(call.args.to_time) };
          const remove = call.args.remove === true;
          const intent: Intent = { intent: "reminders", date: day(call.args.date), time: null, lang, range: "all", remove, ...(!remove && (to.date || to.time) ? { to } : {}) };
          return turn({ display: "", speech: "" }, { via: "claude", intent });
        }
        if (call.name === REMINDER_TOOL) {
          const { date, time } = call.args;
          return turn({ display: "", speech: "" }, {
            via: "claude",
            intent: { intent: "set_reminder", date: typeof date === "string" ? date : null, time: typeof time === "string" ? time : null, lang, range: "all" },
          });
        }
        // permission_missing, or any name ERIX does not list for this owner today. The name is the
        // model's, so only one that looks like an ERIX tool goes into the record.
        if (!allowed.has(call.name)) {
          const named = call.name === "permission_missing" ? String(call.args.tool ?? "") : call.name;
          throw new NotAllowed(/^erix_[a-z_]{1,40}$/.test(named) ? named : "erix");
        }
        if (call.name in STRIKE) {
          const args = { ...call.args };
          for (const key of HIDDEN_INPUTS) delete args[key]; // only code fills these: the model cannot turn a preview into a send
          const leadId = String(args.leadId ?? "");
          // ERIX previews a message and a call with the lead's name. A note and a stage move have
          // no preview, so the name read back for them is looked up in ERIX, never taken from the model.
          const kind = STRIKE[call.name];
          const unnamed = kind === "note" || kind === "stage";
          // Trishar never puts words in the owner's mouth. A call with no reason and a message with
          // no words are not proposed: Trishar asks, and the owner's answer is what gets read back.
          const wordless = kind === "call" ? !given(args.goal) : kind === "whatsapp" && !given(args.text) && !args.template;
          // The kind of call comes from the owner's words (the reason, and the request itself). The
          // model's own reading counts only when it is the stricter one: it can say sales, never service.
          const goal = kind === "call" && !wordless ? String(args.goal).trim().slice(0, 500) : "";
          const purpose = goal ? (args.purpose === "sales" ? "sales" : callKind(`${goal} ${said.text}`)) : null;
          if ((unnamed || wordless || (kind === "call" && !purpose)) && !leads[leadId] && allowed.has("erix_crm_contacts_get")) learn(s, await read(app, "erix_crm_contacts_get", { leadId }), now.getTime());
          if (leads[leadId]) s.focus = leadId; // the lead the owner is acting on: the next "him" is this one
          if (wordless) {
            const who = leads[leadId]?.name;
            if (!who) throw new Refused(call.name, "");
            s.asking = { tool: call.name, leadId, who, at: now.getTime() };
            log({ tool: call.name, result: "question", who });
            return turn(erixSay(lang, kind === "call" ? "whyCall" : "whatToSay", { who }), { via: "claude", listen: "more" });
          }
          if (kind === "call") {
            const who = leads[leadId]?.name;
            if (!who && !purpose) throw new Refused(call.name, "");
            // Only the lead, the reason and the kind go to ERIX: nothing else the model put in.
            return await callOrAsk(leadId, who ?? "", goal, purpose, "claude");
          }
          return await readBack(call.name, args, "claude");
        }
        if (call.name === "erix_connect_voice_get_call") {
          // How a call went is never worded by the model: the same fixed lines as the result Trishar reports itself.
          const ended = await callResult(app, String(call.args.callId ?? ""));
          log({ tool: call.name, result: "read", ...(ended ? { who: ended.who, what: ended.unknown || ended.code } : {}) });
          return turn(ended ? resultLine(lang, "callDone", ended.who || s.last?.who || "lead", ended, ended.summary) : erixSay(lang, "callGoing"), { via: "claude" });
        }
        const data = await read(app, call.name, call.args);
        learn(s, data, now.getTime());
        const [only, ...more] = Object.keys(names(data));
        if (only && !more.length) s.focus = only; // ERIX answered about one lead: the conversation is about them now
        results.push({ id: call.id, content: wrap(call.name, data) });
        log({ tool: call.name, result: "read" });
        sawData = true;
      }
      move = await talk.tell(results);
    }
    if (!move?.text || move.calls.length) return turn(erixSay(lang, "lost"), { via: "claude" });
    const text = move.text.slice(0, 400);
    return turn({ display: text, speech: text }, { via: "claude", lang: /[ఀ-౿]/.test(text) ? "te" : "en", listen: sawData || /\?\s*$/.test(text) ? "more" : null });
  } catch (err) {
    const reply = await problem(err, lang, tokens, callee); // rethrows what is not ERIX's doing
    log({ ...failure(err), ...(yes ? { answer: "yes" as const } : {}) });
    return turn(reply);
  }
}

/** The owner's follow-ups in ERIX, as the people Trishar's own list and reminder flow work on. */
export async function erixPeople(app: Connector, s: ErixSession, now: Date): Promise<Customer[]> {
  await permissions(app, "erix_crm_followups_due");
  const data = await read(app, "erix_crm_followups_due", { when: "all", limit: 25 });
  learn(s, data, now.getTime());
  return people(data, now);
}

/** The spoken line for an ERIX failure outside a turn's own tools. */
export async function erixFailed(err: unknown, lang: Lang, log: Log): Promise<Turn> {
  const tokens = { input: 0, output: 0 };
  const reply = await problem(err, lang, tokens);
  log(failure(err));
  return { reply, lang, via: "rules", listen: null, tokens };
}

/**
 * The result of the call Trishar started, once ERIX has one; null while it is still going.
 * With notes allowed, the result is offered as a note: a Strike like any other, waiting for a yes.
 */
export async function callCheck(app: Connector, s: ErixSession, lang: Lang, now: Date, log: Log): Promise<Turn | null> {
  const call = s.call;
  // While a read-back waits for its answer, the result waits too: a yes must mean one thing.
  if (!call || s.pending) return null;
  const tokens = { input: 0, output: 0 };
  const turn = (reply: Reply, more: Partial<Turn> = {}): Turn => ({ reply, lang, via: "rules", listen: null, tokens, ...more });
  try {
    if (now.getTime() > call.until) {
      delete s.call;
      return turn(erixSay(lang, "callGoing"));
    }
    const ended = await callResult(app, call.id);
    if (!ended) return null;
    delete s.call;
    log({ tool: "erix_connect_voice_get_call", result: "read", who: call.who, what: ended.unknown || ended.code });
    const tools = await permissions(app);
    if (!tools.some((t) => t.name === "erix_crm_notes_add")) return turn(resultLine(lang, "callDone", call.who, ended, ended.summary));
    // The note is the owner's record in ERIX: plain English, with ERIX's code when Trishar has no line for it.
    const content = `Call result: ${callEndSaid("en", ended.code)}${ended.unknown ? ` (${ended.unknown})` : ""}.${ended.summary ? ` ${ended.summary}` : ""}`.slice(0, 5000);
    const p = await propose(app, "erix_crm_notes_add", { leadId: call.leadId, content }, call.who, now.getTime());
    if ("closed" in p) return turn(resultLine(lang, "callDone", call.who, ended, ended.summary));
    s.pending = p;
    log({ tool: p.tool, result: "asked", who: p.who, what: p.what });
    return turn(resultLine(lang, "callOver", call.who, ended), { listen: "confirm", ask: card(p) });
  } catch (err) {
    delete s.call;
    const reply = await problem(err, lang, tokens);
    log(failure(err));
    return turn(reply);
  }
}
