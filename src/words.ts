// Numbers, times and dates as spoken words, for the speech line only; the screen keeps digits.
// Telugu tables follow ECOD voice-runtime numwords.py (standard forms, not yet native-reviewed).
import type { Lang } from "./flow.ts";

const TZ = "Asia/Kolkata";
const EN_ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const EN_TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const EN_ORD = "zeroth first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth twenty-first twenty-second twenty-third twenty-fourth twenty-fifth twenty-sixth twenty-seventh twenty-eighth twenty-ninth thirtieth thirty-first".split(" ");
const TE_ONES = "సున్నా ఒకటి రెండు మూడు నాలుగు ఐదు ఆరు ఏడు ఎనిమిది తొమ్మిది పది పదకొండు పన్నెండు పదమూడు పద్నాలుగు పదిహేను పదహారు పదిహేడు పద్దెనిమిది పంతొమ్మిది".split(" ");
const TE_TENS = ["", "", "ఇరవై", "ముప్పై", "నలభై", "యాభై", "అరవై", "డెబ్బై", "ఎనభై", "తొంభై"];
// Counting people takes its own forms in Telugu: ఇద్దరు, not రెండు.
const TE_PEOPLE = ["", "ఒకరు", "ఇద్దరు", "ముగ్గురు", "నలుగురు", "ఐదుగురు", "ఆరుగురు", "ఏడుగురు"];
const TE_WEEKDAYS = ["ఆదివారం", "సోమవారం", "మంగళవారం", "బుధవారం", "గురువారం", "శుక్రవారం", "శనివారం"];
const EN_WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** 0-99 in words. */
export function cardinal(n: number, lang: Lang): string {
  if (!Number.isInteger(n) || n < 0 || n > 99) throw new RangeError(`no words for ${n}`);
  const [ones, tens] = lang === "te" ? [TE_ONES, TE_TENS] : [EN_ONES, EN_TENS];
  if (n < 20) return ones[n];
  const o = n % 10;
  return tens[Math.floor(n / 10)] + (o ? (lang === "te" ? " " : "-") + ones[o] : "");
}

/** How many people: "ఐదుగురు" / "five". */
export function people(n: number, lang: Lang): string {
  if (lang === "te") return TE_PEOPLE[n] ?? `${cardinal(n, "te")} మంది`;
  return cardinal(n, "en");
}

// Parts of the clock time in India time.
function parts(at: Date) {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "numeric", minute: "numeric", weekday: "short", day: "numeric", hourCycle: "h23" });
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
  return { h: Number(p.hour), m: Number(p.minute), day: Number(p.day), weekday };
}

/** "ఉదయం పది గంటలకు" / "ten in the morning". */
export function spokenTime(at: Date, lang: Lang): string {
  const { h, m } = parts(at);
  const h12 = h % 12 || 12;
  if (lang === "te") {
    const part = h < 5 ? "రాత్రి" : h < 12 ? "ఉదయం" : h < 16 ? "మధ్యాహ్నం" : h < 20 ? "సాయంత్రం" : "రాత్రి";
    const hour = cardinal(h12, "te");
    if (m === 0) return `${part} ${hour} గంటలకు`;
    if (m === 30) return `${part} ${hour}న్నరకు`;
    return `${part} ${hour} గంటల ${cardinal(m, "te")} నిమిషాలకు`;
  }
  if (h === 12 && m === 0) return "twelve noon";
  if (h === 0 && m === 0) return "midnight";
  const part = h < 5 ? "at night" : h < 12 ? "in the morning" : h < 17 ? "in the afternoon" : h < 21 ? "in the evening" : "at night";
  const min = m === 0 ? "" : m < 10 ? ` oh ${cardinal(m, "en")}` : ` ${cardinal(m, "en")}`;
  return `${cardinal(h12, "en")}${min} ${part}`;
}

const DAY_MS = 86_400_000;
const istDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(d);

/** Days from today, in India time: 0 today, 1 tomorrow, or null beyond the day after. */
export function daysAhead(at: Date, now: Date): number | null {
  const d = [0, 1, 2].find((n) => istDay(new Date(now.getTime() + n * DAY_MS)) === istDay(at));
  return d ?? null;
}

/** "రేపు" / "tomorrow", or the weekday and date beyond the day after tomorrow. */
export function spokenDay(at: Date, now: Date, lang: Lang): string {
  const ahead = daysAhead(at, now);
  const { day, weekday } = parts(at);
  // A date is said as an ordinal: ఒకటి -> ఒకటో, రెండు -> రెండో, ముప్పై -> ముప్పయ్యో.
  const teOrd = (n: number) => cardinal(n, "te").replace(/ై$/, "య్యో").replace(/[ుి]$/, "ో");
  if (lang === "te") return ahead !== null ? ["ఈరోజు", "రేపు", "ఎల్లుండి"][ahead] : `${TE_WEEKDAYS[weekday]}, ${teOrd(day)} తేదీ`;
  return ahead !== null ? ["today", "tomorrow", "the day after tomorrow"][ahead] : `on ${EN_WEEKDAYS[weekday]}, the ${EN_ORD[day]}`;
}

/** Screen form: "రేపు (29 నవం, ఆది) ఉదయం 10:00" / "tomorrow (Sun, 29 Nov), 10:00 am"; no brackets past the day after. */
export function shownWhen(at: Date, now: Date, lang: Lang): string {
  const loc = lang === "te" ? "te-IN" : "en-IN";
  const date = new Intl.DateTimeFormat(loc, { timeZone: TZ, weekday: "short", day: "numeric", month: "short" }).format(at);
  const { h } = parts(at);
  const ahead = daysAhead(at, now);
  if (lang === "te") {
    const part = h < 5 ? "రాత్రి" : h < 12 ? "ఉదయం" : h < 16 ? "మధ్యాహ్నం" : h < 20 ? "సాయంత్రం" : "రాత్రి";
    const clock = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "numeric", minute: "2-digit", hourCycle: "h12" }).format(at).replace(/\s?[ap]m$/i, "");
    const day = ahead !== null ? `${["ఈరోజు", "రేపు", "ఎల్లుండి"][ahead]} (${date})` : date;
    return `${day} ${part} ${clock}`;
  }
  const clock = new Intl.DateTimeFormat("en-IN", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(at);
  const day = ahead !== null ? `${["today", "tomorrow", "day after tomorrow"][ahead]} (${date})` : `on ${date}`;
  return `${day}, ${clock}`;
}
