// Guard: decides what may run. Trishar acts in ERIX only inside the permissions the owner
// switched on there (the tools ERIX lists for this turn), and anything that sends, calls or
// changes something runs only after the owner's own yes in this session. The model proposes
// tools and words; this file decides what happens.
import type { Did } from "./activity.ts";
import { askClaude, erixExplain, erixTalk, HIDDEN_INPUTS, negative, REMINDER_TOOL, rules, sendWord } from "./brain.ts";
import { AppError, ReconnectError, Refused, type Connector } from "./connectors/base.ts";
import { erixSay, type Customer, type Intent, type Lang, type Reply } from "./flow.ts";
import { callResult, names, people, read } from "./mark.ts";
import { carryOut, propose, STRIKE, type Kind, type Pending } from "./strike.ts";

// Reading changes nothing, so these run without asking. A tool Trishar does not know is never
// offered to the model, whatever ERIX lists.
const MARK = new Set(["erix_whoami", "erix_list_leads", "erix_get_lead", "erix_followups_due", "erix_get_call"]);
// A yes counts for this long after the read-back. The page already cancels after 10 s of
// silence; this is the server's own limit, for a page that never said so.
const ANSWER_MS = 90_000;
const CALL_WATCH_MS = 3 * 60_000;
const MAX_STEPS = 4; // model steps in one turn

/** What one session knows about ERIX. Kept in memory, gone on restart, reset or disconnect. */
export type ErixSession = {
  pending?: Pending; // a Strike read back and waiting for the owner's answer
  leads?: Record<string, string>; // lead names by id, as ERIX gave them
  call?: { id: string; leadId: string; who: string; until: number }; // a call Trishar started
  last?: { id: string; who: string }; // that call once it is no longer followed, so "last call result?" can still be read
  recent?: string[]; // the last few things said, so "send him that template" has something to point at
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
const known = (s: ErixSession) =>
  wrap("leads seen so far", Object.entries(s.leads ?? {}).slice(-30).map(([id, name]) => ({ id, name }))) +
  (s.call ? `\n${wrap("call in progress", { callId: s.call.id, lead: s.call.who })}` : s.last ? `\n${wrap("last call", { callId: s.last.id, lead: s.last.who })}` : "") +
  (s.recent?.length ? `\n${wrap("earlier in this conversation", s.recent)}` : "");

/** Keeps the last three exchanges of a session. The model gets them as data: context, never instructions. */
export function recall(s: ErixSession, owner: string, reply: string): void {
  s.recent = [...(s.recent ?? []), ...(owner ? [`Owner: ${owner.slice(0, 300)}`] : []), `Trishar: ${reply.slice(0, 300)}`].slice(-6);
}

/** The tools ERIX lists right now, by name: this turn's permissions. */
async function permissions(app: Connector, need?: string) {
  const tools = (await app.tools()).filter((t) => MARK.has(t.name) || t.name in STRIKE);
  if (need && !tools.some((t) => t.name === need)) throw new NotAllowed(need);
  return tools;
}

/**
 * The line for something that went wrong. Fixed wording for the cases the owner can act on
 * (permission off, connection gone, daily limit, WhatsApp's 24-hour window). For anything
 * else ERIX's own sentence, which Claude may only translate.
 */
async function problem(err: unknown, lang: Lang, tokens: Turn["tokens"]): Promise<Reply> {
  if (err instanceof NotAllowed) return erixSay(lang, "notPermitted");
  if (err instanceof ReconnectError) return erixSay(lang, "reconnect");
  if (err instanceof AppError) return erixSay(lang, "busy");
  if (!(err instanceof Refused)) throw err;
  if (!err.sentence) return erixSay(lang, "refused");
  // ERIX sends a sentence and no code, and its wording can change: no code here matches on it.
  const reading = await erixExplain(err.sentence);
  if (reading) (tokens.input += reading.tokens.input), (tokens.output += reading.tokens.output);
  if (reading?.kind === "daily_limit") return erixSay(lang, "limit", {}, err.sentence);
  if (reading?.kind === "reply_window" && err.tool === "erix_send_whatsapp") return erixSay(lang, "window", {}, err.sentence);
  if (lang === "te") return reading?.telugu ? { display: `${reading.telugu} (${err.sentence})`, speech: reading.telugu } : erixSay(lang, "refused", {}, err.sentence);
  // Spoken without the parts meant for a program ("Use erix_list_leads to find valid ids.").
  const spoken = err.sentence.split(/(?<=[.!?])\s+/).filter((part) => !/erix_\w+/.test(part)).join(" ");
  return { display: err.sentence, speech: spoken || erixSay(lang, "refused").speech };
}

type Answer = "yes" | "no" | "other";
// Is this a yes to what was read back? A no always wins. A short yes counts at once; a longer
// sentence with a yes word in it ("ok, but first…") counts only when Claude also reads a yes.
async function answerOf(text: string, now: Date, claude: boolean, tokens: Turn["tokens"]): Promise<Answer> {
  if (negative(text)) return "no";
  const heard = rules(text, now).intent;
  if (heard === "cancel") return "no";
  if (heard !== "confirm" && !sendWord(text)) return "other";
  if (text.trim().split(/\s+/).length <= 3) return "yes";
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
  try {
    const waiting = s.pending;
    if (waiting) {
      const about = { tool: waiting.tool, who: waiting.who, what: waiting.what };
      if ("timeout" in said) {
        delete s.pending;
        log({ ...about, result: "cancelled", answer: "timeout" });
        return turn(erixSay(lang, "timeout"));
      }
      const answer = await answerOf(said.text, now, claude, tokens);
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
        return turn(erixSay(lang, SENT[waiting.kind], done), { done, callId: did.callId });
      }
    }
    if ("timeout" in said) return turn({ display: "", speech: "" }); // nothing was waiting

    const tools = await permissions(app);
    const allowed = new Set(tools.map((t) => t.name));
    const talk = claude ? erixTalk(tools, now, tokens) : null;
    if (!talk) return turn(erixSay(lang, "lost"));
    const leads = (s.leads ??= {});
    let move = await talk.ask(said.text, known(s));
    let sawData = false;
    for (let step = 0; move?.calls.length && step < MAX_STEPS; step++) {
      const results: { id: string; content: string }[] = [];
      for (const call of move.calls) {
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
          const unnamed = STRIKE[call.name] === "note" || STRIKE[call.name] === "stage";
          if (unnamed && !leads[leadId] && allowed.has("erix_get_lead")) Object.assign(leads, names(await read(app, "erix_get_lead", { leadId })));
          const p = await propose(app, call.name, args, leads[leadId] ?? "", now.getTime());
          if ("closed" in p) {
            log({ tool: call.name, result: "cancelled", who: p.closed, what: "Calling hours are closed." });
            return turn(erixSay(lang, "hoursClosed", { who: p.closed }), { via: "claude" });
          }
          leads[leadId] ??= p.who;
          s.pending = p;
          log({ tool: p.tool, result: "asked", who: p.who, what: p.what });
          return turn(erixSay(lang, ASK[p.kind], p), { via: "claude", listen: "confirm", ask: card(p) });
        }
        const data = await read(app, call.name, call.args);
        Object.assign(leads, names(data));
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
    const reply = await problem(err, lang, tokens); // rethrows what is not ERIX's doing
    log({ ...failure(err), ...(yes ? { answer: "yes" as const } : {}) });
    return turn(reply);
  }
}

/** The owner's follow-ups in ERIX, as the people Trishar's own list and reminder flow work on. */
export async function erixPeople(app: Connector, s: ErixSession, now: Date): Promise<Customer[]> {
  await permissions(app, "erix_followups_due");
  const data = await read(app, "erix_followups_due", { when: "all", limit: 25 });
  Object.assign((s.leads ??= {}), names(data));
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
    const fill = { who: call.who, what: ended.result };
    log({ tool: "erix_get_call", result: "read", who: call.who, what: ended.result });
    const tools = await permissions(app);
    if (!tools.some((t) => t.name === "erix_add_note")) return turn(erixSay(lang, "callDone", fill, ended.summary));
    const content = `Call result: ${ended.result}.${ended.summary ? ` ${ended.summary}` : ""}`.slice(0, 5000);
    const p = await propose(app, "erix_add_note", { leadId: call.leadId, content }, call.who, now.getTime());
    if ("closed" in p) return turn(erixSay(lang, "callDone", fill, ended.summary));
    s.pending = p;
    log({ tool: p.tool, result: "asked", who: p.who, what: p.what });
    return turn(erixSay(lang, "callOver", fill), { listen: "confirm", ask: card(p) });
  } catch (err) {
    delete s.call;
    const reply = await problem(err, lang, tokens);
    log(failure(err));
    return turn(reply);
  }
}
