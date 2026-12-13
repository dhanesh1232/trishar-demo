// When a reminder fires, as the screen shows it and as the voice says it. The voice gets
// digits and Sarvam reads them itself (enable_preprocessing): the founder's pick on
// 28 Nov 2026 after hearing both forms (samples/after vs samples/after-digits).
import type { Lang } from "./flow.ts";

const TZ = "Asia/Kolkata";
const DAY_MS = 86_400_000;
const istDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(d);
const hourOf = (at: Date) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }).format(at));
const teDayPart = (h: number) => (h < 5 ? "రాత్రి" : h < 12 ? "ఉదయం" : h < 16 ? "మధ్యాహ్నం" : h < 20 ? "సాయంత్రం" : "రాత్రి");
const TE_REL = ["ఈరోజు", "రేపు", "ఎల్లుండి"];

// Product names said as one word, never spelled out letter by letter ("E-R-I-X"). The screen keeps
// the written name; only the voice gets these.
const ONE_WORD: [RegExp, en: string, te: string][] = [
  [/\bECODrIx\b/gi, "Ecodrix", "ఎకోడ్రిక్స్"],
  [/\bERIX\b/gi, "Erix", "ఎరిక్స్"],
];
export const oneWord = (speech: string, lang: Lang) => ONE_WORD.reduce((s, [re, en, te]) => s.replace(re, lang === "te" ? te : en), speech);

/** Days from today, in India time: 0 today, 1 tomorrow, 2 the day after, else null. */
export function daysAhead(at: Date, now: Date): number | null {
  const d = [0, 1, 2].find((n) => istDay(new Date(now.getTime() + n * DAY_MS)) === istDay(at));
  return d ?? null;
}

/** Spoken: "రేపు ఉదయం 10 గంటలకు" / "tomorrow at 10 AM". */
export function spokenWhen(at: Date, now: Date, lang: Lang): string {
  const ahead = daysAhead(at, now);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "numeric", minute: "2-digit", hourCycle: "h12" }).formatToParts(at).map((p) => [p.type, p.value]),
  );
  const clock = parts.minute === "00" ? parts.hour : `${parts.hour}:${parts.minute}`;
  if (lang === "te") {
    const day = ahead !== null ? TE_REL[ahead] : new Intl.DateTimeFormat("te-IN", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" }).format(at);
    return `${day} ${teDayPart(hourOf(at))} ${clock}${parts.minute === "00" ? " గంటలకు" : " కి"}`;
  }
  const day = ahead !== null ? ["today", "tomorrow", "the day after tomorrow"][ahead] : `on ${new Intl.DateTimeFormat("en-IN", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" }).format(at)}`;
  return `${day} at ${clock} ${parts.dayPeriod.toUpperCase()}`;
}

/** Screen: "రేపు (29 నవం, ఆది) ఉదయం 10:00" / "tomorrow (Sun, 29 Nov), 10:00 am"; no brackets past the day after. */
export function shownWhen(at: Date, now: Date, lang: Lang): string {
  const loc = lang === "te" ? "te-IN" : "en-IN";
  const date = new Intl.DateTimeFormat(loc, { timeZone: TZ, weekday: "short", day: "numeric", month: "short" }).format(at);
  const ahead = daysAhead(at, now);
  if (lang === "te") {
    const clock = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "numeric", minute: "2-digit", hourCycle: "h12" }).format(at).replace(/\s?[ap]m$/i, "");
    const day = ahead !== null ? `${TE_REL[ahead]} (${date})` : date;
    return `${day} ${teDayPart(hourOf(at))} ${clock}`;
  }
  const clock = new Intl.DateTimeFormat("en-IN", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(at);
  const day = ahead !== null ? `${["today", "tomorrow", "day after tomorrow"][ahead]} (${date})` : `on ${date}`;
  return `${day}, ${clock}`;
}
