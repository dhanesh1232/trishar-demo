// The one Trishar flow: list pending follow-ups, read back a reminder, save it only
// after the owner says yes. Replies are built here from data, never written by the
// model, so the read-back always matches exactly what gets saved.
import { randomUUID } from "node:crypto";
import { shownWhen, spokenWhen } from "./words.ts";

export type Lang = "te" | "en";
export type Range = "all" | "today" | "tomorrow" | "overdue" | "week";
export type Intent = {
  intent: "list_pending" | "set_reminder" | "confirm" | "cancel" | "unknown";
  date: string | null; // YYYY-MM-DD, India time
  time: string | null; // HH:MM, 24-hour
  lang: Lang;
  range?: Range; // which follow-ups list_pending means; "all" when no day was said
};
export type Customer = { id: string; name: string; name_te: string; phone: string; followUp: boolean; dueInDays?: number };
export type Reminder = {
  id: string;
  customerId: string;
  customerName: string;
  at: string;
  createdAt: string;
};
export type Session = {
  proposal?: { customers: Customer[]; at: string };
  listed?: string[]; // ids in the last list: who "them" means
  last?: Record<string, number>; // wording used last time, per reply
};
/** `display` goes on the screen; `speech` goes to the voice. */
export type Reply = { display: string; speech: string };

const TZ = "Asia/Kolkata";
const DAY_MS = 86_400_000;

export function istDate(now: Date, addDays = 0): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(now.getTime() + addDays * DAY_MS));
}

// India has no daylight saving, so the +05:30 offset is exact all year.
export function istInstant(date: string, time: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const at = new Date(`${date}T${time}:00+05:30`);
  return Number.isNaN(at.getTime()) || istDate(at) !== date ? null : at; // rejects 30 Feb
}

// Which pending follow-ups a range covers, by days until due (below 0 is overdue).
// "This week" is the next 7 days from today.
export const IN_RANGE: Record<Range, (days: number) => boolean> = {
  all: () => true,
  today: (d) => d === 0,
  tomorrow: (d) => d === 1,
  overdue: (d) => d < 0,
  week: (d) => d >= 0 && d <= 6,
};
const SCOPE: Record<Lang, Record<Range, string>> = {
  en: { all: "pending", today: "due today", tomorrow: "due tomorrow", overdue: "overdue", week: "due this week" },
  te: { all: "pending", today: "ఈరోజు", tomorrow: "రేపు", overdue: "గడువు దాటిన", week: "ఈ వారం" },
};

// Values a template fills in. Each reply is rendered twice from the same wording: for the
// screen and for the voice. Only `when` differs; the voice reads the digits itself.
type Fill = {
  names: string; // customer names, in Telugu script for Telugu
  n: number;
  who: string; // "5 మంది"
  count: string; // "5"
  when: string; // "రేపు (29 నవం, ఆది) ఉదయం 10:00 కి" on screen, "రేపు ఉదయం 10 గంటలకు" spoken
  scope: string; // "due tomorrow" / "రేపు", for a filtered list
};
type Wording = (f: Fill) => string;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// Telugu lines keep English words in Latin letters and Telugu in Telugu script: Sarvam
// reads romanised Telugu badly. Short sentences; every "done" starts with "Done".
const WORDINGS: Record<Lang, Record<string, Wording[]>> = {
  en: {
    pending: [
      (f) => `${cap(f.who)} ${f.n === 1 ? "customer has a pending follow-up" : "customers have pending follow-ups"}. ${f.names}.`,
      (f) => `You have ${f.who} ${f.n === 1 ? "customer" : "customers"} to follow up with. ${f.names}.`,
      (f) => `${f.names}. ${f.n === 1 ? "That's the one" : `That's ${f.who}`} waiting for a follow-up.`,
    ],
    nonePending: [() => "No pending follow-ups right now. You're all caught up.", () => "Nobody is waiting for a follow-up today."],
    pendingIn: [
      (f) => `${f.n === 1 ? "1 follow-up" : `${f.who} follow-ups`} ${f.scope}: ${f.names}.`,
      (f) => `${f.names}. ${f.n === 1 ? "That's the one" : `That's ${f.who}`} ${f.scope}.`,
    ],
    noneIn: [(f) => `No follow-ups ${f.scope}.`, (f) => `Nothing ${f.scope} right now.`],
    nobodyListed: [() => "That list was empty, so there's no one to remind. Ask me who has pending follow-ups."],
    askWhen: [() => "When should I remind you? You can say, tomorrow at ten.", () => "Sure. What day and time?"],
    past: [() => "That time has already gone. Tell me a later time.", () => "That's in the past. Please pick a later time."],
    readBack: [
      (f) => `Okay. A reminder for ${f.names}, ${f.when}. Shall I save it?`,
      (f) => `So, ${f.when}, I'll remind you about ${f.names}. Should I go ahead?`,
    ],
    done: [
      (f) => `Done. ${cap(f.count)} ${f.n === 1 ? "reminder" : "reminders"} saved.`,
      (f) => `Done. I'll remind you ${f.when}.`,
    ],
    cancelled: [() => "Okay, cancelled. Nothing saved.", () => "No problem. I didn't save anything."],
    ok: [() => "Okay.", () => "Alright."],
    nothing: [
      () => "There's nothing to confirm right now. Ask me who needs a follow-up.",
      () => "Nothing is waiting for a yes. Ask me about pending follow-ups first.",
    ],
    waiting: [() => "Should I save it? Just say yes or no.", () => "Say yes to save, or no to cancel."],
    help: [
      () => "I can tell you who needs a follow-up, and set reminders. Try asking, who has pending follow-ups?",
      () => "Ask me which customers have pending follow-ups.",
    ],
  },
  te: {
    pending: [
      (f) => `${f.n === 1 ? "ఒక customer" : `${f.who} customers`} కి follow-up pending ఉంది. ${f.names}.`,
      (f) => `Follow-up కోసం ${f.who} ఉన్నారు. ${f.names}.`,
      (f) => (f.n === 1 ? `${f.names} కి follow-up చేయాలి.` : `${f.names}. వీళ్ళందరికీ follow-up చేయాలి.`),
    ],
    nonePending: [() => "ఇప్పుడు ఎవరికీ follow-up pending లేదు.", () => "అందరికీ follow-up అయిపోయింది. ఏమీ pending లేదు."],
    pendingIn: [
      (f) => `${f.scope} ${f.n === 1 ? "ఒక్కరికే" : `${f.who} కి`} follow-up ఉంది. ${f.names}.`,
      (f) => `${f.names}. ${f.scope} follow-up ${f.n === 1 ? "వీరికే" : "వీళ్ళకి"}.`,
    ],
    noneIn: [(f) => `${f.scope} ఎవరికీ follow-up లేదు.`, (f) => `${f.scope} follow-ups ఏమీ లేవు.`],
    nobodyListed: [() => "ఆ list లో ఎవరూ లేరు, అందుకే reminder పెట్టలేను. ముందు pending follow-ups ఎవరికి ఉన్నాయో అడగండి."],
    askWhen: [() => "ఎప్పుడు గుర్తు చేయాలి? రేపు పది గంటలకు, అలా చెప్పండి.", () => "సరే. ఏ రోజు, ఏ టైమ్ కి?"],
    past: [() => "ఆ టైమ్ అయిపోయింది. ఇంకొంచెం తర్వాతి టైమ్ చెప్పండి.", () => "అది ఇప్పటికే దాటిపోయింది. వేరే టైమ్ చెప్పండి."],
    readBack: [
      (f) => `సరే. ${f.names} కి, ${f.when} reminder పెడతాను. పెట్టనా?`,
      (f) => `${f.when}, ${f.names} గురించి గుర్తు చేస్తాను. Save చేయనా?`,
    ],
    done: [(f) => `Done. ${f.count} reminders save చేశాను.`, (f) => `Done. ${f.when} గుర్తు చేస్తాను.`],
    cancelled: [() => "సరే, cancel చేశాను. ఏదీ save చేయలేదు.", () => "పర్లేదు. ఏమీ save చేయలేదు."],
    ok: [() => "సరే.", () => "ఓకే."],
    nothing: [
      () => "ఇప్పుడు confirm చేయడానికి ఏమీ లేదు. ముందు pending follow-ups అడగండి.",
      () => "Save చేయడానికి ఏమీ లేదు. ఎవరికి follow-up ఉందో అడగండి.",
    ],
    waiting: [() => "Save చేయనా? అవును లేదా వద్దు అని చెప్పండి.", () => "Save చేయాలంటే అవును అనండి. వద్దంటే వద్దు అనండి."],
    help: [
      () => "ఎవరికి follow-up pending ఉందో చెప్తాను. Reminders కూడా పెడతాను. ఇలా అడగండి, pending follow-ups ఎవరికి ఉన్నాయి?",
      () => "Pending follow-ups ఎవరికి ఉన్నాయో అడగండి.",
    ],
  },
};

type Options = { rng?: () => number };

// `save` must throw on failure: then the proposal stays and no "Done" is said.
export function respond(
  it: Intent,
  s: Session,
  now: Date,
  customers: Customer[],
  save: (reminders: Reminder[]) => void,
  { rng = Math.random }: Options = {},
): Reply {
  const lang = it.lang;
  const say = (key: string, chosen: Customer[] = [], at?: Date, range: Range = "all"): Reply => {
    const options = WORDINGS[lang][key];
    // Never the same wording twice in a row for the same reply.
    const last = s.last?.[key];
    let i = Math.floor(rng() * options.length);
    if (options.length > 1 && i === last) i = (i + 1) % options.length;
    s.last = { ...s.last, [key]: i };
    const names = chosen.map((c) => (lang === "te" ? c.name_te : c.name));
    const list = lang === "te" ? names.join(", ") : new Intl.ListFormat("en-IN", { type: "conjunction" }).format(names);
    const n = chosen.length;
    const fill = { names: list, n, who: lang === "te" ? `${n} మంది` : String(n), count: String(n), scope: SCOPE[lang][range] };
    return {
      display: options[i]({ ...fill, when: at ? shownWhen(at, now, lang) + (lang === "te" ? " కి" : "") : "" }),
      speech: options[i]({ ...fill, when: at ? spokenWhen(at, now, lang) : "" }),
    };
  };
  const due = customers.filter((c) => c.followUp);

  switch (it.intent) {
    case "list_pending": {
      delete s.proposal;
      const range = it.range ?? "all";
      const shown = due.filter((c) => IN_RANGE[range](c.dueInDays ?? 0));
      s.listed = shown.map((c) => c.id);
      if (range === "all") return shown.length ? say("pending", shown) : say("nonePending");
      return shown.length ? say("pendingIn", shown, undefined, range) : say("noneIn", [], undefined, range);
    }

    case "set_reminder": {
      delete s.proposal;
      // "Them" is whoever the last list named; before any list, everyone due.
      const targets = s.listed ? due.filter((c) => s.listed!.includes(c.id)) : due;
      if (!targets.length) return say(s.listed ? "nobodyListed" : "nonePending");
      const at = it.date && it.time ? istInstant(it.date, it.time) : null;
      if (!at) return say("askWhen");
      if (at <= now) return say("past");
      s.proposal = { customers: targets, at: at.toISOString() };
      return say("readBack", targets, at);
    }

    case "confirm": {
      if (!s.proposal) return say("nothing");
      const { customers: chosen, at } = s.proposal;
      if (new Date(at) <= now) {
        delete s.proposal;
        return say("past");
      }
      const createdAt = now.toISOString();
      save(chosen.map((c) => ({ id: randomUUID(), customerId: c.id, customerName: c.name, at, createdAt })));
      delete s.proposal;
      return say("done", chosen, new Date(at));
    }

    case "cancel":
      if (!s.proposal) return say("ok");
      delete s.proposal;
      return say("cancelled");

    default:
      return say(s.proposal ? "waiting" : "help");
  }
}
