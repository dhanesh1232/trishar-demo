// The one Trishar flow: list pending follow-ups, read back a reminder, save it only
// after the owner says yes. Replies are built here from data, never written by the
// model, so the read-back always matches exactly what gets saved.
import { randomUUID } from "node:crypto";

export type Lang = "te" | "en";
export type Intent = {
  intent: "list_pending" | "set_reminder" | "confirm" | "cancel" | "unknown";
  date: string | null; // YYYY-MM-DD, India time
  time: string | null; // HH:MM, 24-hour
  lang: Lang;
};
export type Customer = { id: string; name: string; name_te: string; followUp: boolean };
export type Reminder = {
  id: string;
  customerId: string;
  customerName: string;
  at: string;
  createdAt: string;
};
export type Session = { proposal?: { customers: Customer[]; at: string } };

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

function teTime(at: Date): string {
  const [h, m] = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "numeric", minute: "2-digit", hourCycle: "h23" })
    .format(at)
    .split(":")
    .map(Number);
  const part = h < 5 ? "రాత్రి" : h < 12 ? "ఉదయం" : h < 16 ? "మధ్యాహ్నం" : h < 20 ? "సాయంత్రం" : "రాత్రి";
  const h12 = h % 12 || 12;
  return m ? `${part} ${h12}:${String(m).padStart(2, "0")} కి` : `${part} ${h12} గంటలకు`;
}

function when(at: Date, now: Date, lang: Lang): string {
  const ahead = [0, 1, 2].find((d) => istDate(now, d) === istDate(at));
  if (lang === "te") {
    const day = new Intl.DateTimeFormat("te-IN", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" }).format(at);
    const rel = ahead === undefined ? "" : `${["ఈరోజు", "రేపు", "ఎల్లుండి"][ahead]}, `;
    return `${rel}${day}, ${teTime(at)}`;
  }
  const day = new Intl.DateTimeFormat("en-IN", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" }).format(at);
  const time = new Intl.DateTimeFormat("en-IN", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(at);
  const rel = ahead === undefined ? "" : ` (${["today", "tomorrow", "day after tomorrow"][ahead]})`;
  return `on ${day}${rel} at ${time}`;
}

const list = (names: string[], lang: Lang) =>
  new Intl.ListFormat(lang === "te" ? "te-IN" : "en-IN", { type: "conjunction" }).format(names);

// Telugu lines keep English words in Latin letters: Sarvam reads romanised Telugu badly.
const say = {
  en: {
    pending: (names: string, n: number) =>
      n === 1 ? `1 customer has a pending follow-up: ${names}.` : `${n} customers have pending follow-ups: ${names}.`,
    nonePending: "No customer has a pending follow-up right now.",
    askWhen: "When should I set the reminder? For example, say: tomorrow at 10 am.",
    past: "That time has already passed. Please say a later time.",
    readBack: (names: string, at: string) =>
      `I will set a follow-up reminder for ${names}, ${at}. Shall I save it? Say yes or no.`,
    done: (n: number) => `Done. ${n} ${n === 1 ? "reminder" : "reminders"} saved.`,
    cancelled: "Okay, cancelled. Nothing was saved.",
    ok: "Okay.",
    nothing: "There is nothing to confirm. Ask me who has pending follow-ups.",
    waiting: "Please say yes to save the reminder, or no to cancel.",
    help: "I can tell you who has pending follow-ups and set reminders for them. Try: who has pending follow-ups?",
  },
  te: {
    pending: (names: string, n: number) => `${n} మంది customers కి follow-up pending ఉంది: ${names}.`,
    nonePending: "ఇప్పుడు ఏ customer కీ follow-up pending లేదు.",
    askWhen: "Reminder ఎప్పుడు పెట్టాలి? ఉదాహరణకు, రేపు ఉదయం 10 గంటలకు అని చెప్పండి.",
    past: "ఆ టైమ్ అయిపోయింది. ఇంకా తర్వాతి టైమ్ చెప్పండి.",
    readBack: (names: string, at: string) =>
      `${names} కి ${at} follow-up reminder పెడతాను. Save చేయమంటారా? అవును లేదా వద్దు అని చెప్పండి.`,
    done: (n: number) => `Done. ${n} reminders save చేశాను.`,
    cancelled: "సరే, cancel చేశాను. ఏదీ save చేయలేదు.",
    ok: "సరే.",
    nothing: "Confirm చేయడానికి ఏమీ లేదు. ముందు pending follow-ups ఎవరికి ఉన్నాయో అడగండి.",
    waiting: "Save చేయాలంటే అవును అనండి, వద్దంటే వద్దు అనండి.",
    help: "Pending follow-ups ఎవరికి ఉన్నాయో చెప్తాను, వాళ్ళకి reminders పెడతాను. ఇలా అడగండి: pending follow-ups ఎవరికి ఉన్నాయి?",
  },
};

// `save` must throw on failure: then the proposal stays and no "Done" is said.
export function respond(
  it: Intent,
  s: Session,
  now: Date,
  customers: Customer[],
  save: (reminders: Reminder[]) => void,
): string {
  const t = say[it.lang];
  const names = (cs: Customer[]) => list(cs.map((c) => (it.lang === "te" ? c.name_te : c.name)), it.lang);
  const due = customers.filter((c) => c.followUp);

  switch (it.intent) {
    case "list_pending":
      delete s.proposal;
      return due.length ? t.pending(names(due), due.length) : t.nonePending;

    case "set_reminder": {
      delete s.proposal;
      if (!due.length) return t.nonePending;
      const at = it.date && it.time ? istInstant(it.date, it.time) : null;
      if (!at) return t.askWhen;
      if (at <= now) return t.past;
      s.proposal = { customers: due, at: at.toISOString() };
      return t.readBack(names(due), when(at, now, it.lang));
    }

    case "confirm": {
      if (!s.proposal) return t.nothing;
      const { customers: chosen, at } = s.proposal;
      if (new Date(at) <= now) {
        delete s.proposal;
        return t.past;
      }
      const createdAt = now.toISOString();
      save(chosen.map((c) => ({ id: randomUUID(), customerId: c.id, customerName: c.name, at, createdAt })));
      delete s.proposal;
      return t.done(chosen.length);
    }

    case "cancel":
      if (!s.proposal) return t.ok;
      delete s.proposal;
      return t.cancelled;

    default:
      return s.proposal ? t.waiting : t.help;
  }
}
