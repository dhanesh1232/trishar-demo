// A per-visitor rate limit and two spend caps, today and this month (India time), for the paid APIs:
// Claude and Sarvam (speech-to-text and voice). Spend is an estimate that errs high, kept in whole
// paise. Past either cap the app drops to text-only demo mode: until midnight, or until the 1st.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// ₹ before GST. Speech-to-text: ECOD core-agent's price (₹0.49 a minute), charged for the
// longest clip (15 s). Text-to-speech: Sarvam's Bulbul v4 Flash launch post (Oct 2026),
// ₹20 per 10,000 characters; v3 ₹30. Claude Haiku 5.5: $0.10 in / $0.50 out per million
// tokens, at ₹90 to the dollar, which errs high.
const GST = 1.18;
export const cost = {
  stt: () => 0.49 * (15 / 60) * GST,
  tts: (chars: number, model: string) => (chars / 1000) * (model === "bulbul:v3" ? 3 : 2) * GST,
  claude: (input: number, output: number) => ((input * 0.1 + output * 0.5) / 1e6) * 90 * GST,
};

const istDay = (t: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(t);
type Spent = { day: string; month: string; dayPaise: number; monthPaise: number }; // YYYY-MM-DD, YYYY-MM, whole paise

export class Limits {
  private recent = new Map<string, number[]>(); // visitor -> turn times in the last minute
  private today = new Map<string, number>(); // visitor -> turns today
  private day = "";
  private spent: Spent = { day: "", month: "", dayPaise: 0, monthPaise: 0 };
  private o: { perMinute: number; perDay: number; capInr: number; monthCapInr: number; file: string };

  constructor(o: { perMinute: number; perDay: number; capInr: number; monthCapInr: number; file: string }) {
    this.o = o;
    try {
      const saved = JSON.parse(readFileSync(o.file, "utf8"));
      // The file from before the monthly cap held rupees for today only: carried over, rounded up.
      this.spent = typeof saved.inr === "number"
        ? { day: saved.day, month: String(saved.day).slice(0, 7), dayPaise: Math.ceil(saved.inr * 100), monthPaise: Math.ceil(saved.inr * 100) }
        : saved;
    } catch (err) {
      if ((err as { code?: string }).code !== "ENOENT") console.error("spend: unreadable, starting at 0");
    }
  }

  /** Counts a turn. Returns why it is refused, or null when allowed. */
  take(visitor: string, now = Date.now()): "minute" | "day" | null {
    if (istDay(now) !== this.day) {
      this.day = istDay(now);
      this.today.clear();
    }
    const times = (this.recent.get(visitor) ?? []).filter((t) => now - t < 60_000);
    if (times.length >= this.o.perMinute) return "minute";
    if ((this.today.get(visitor) ?? 0) >= this.o.perDay) return "day";
    times.push(now);
    this.recent.set(visitor, times);
    this.today.set(visitor, (this.today.get(visitor) ?? 0) + 1);
    if (this.recent.size > 5000) this.recent.clear(); // bound memory; a reset only forgives
    return null;
  }

  spend(inr: number, now = Date.now()): void {
    const [day, month, paise] = [istDay(now), istDay(now).slice(0, 7), Math.ceil(inr * 100)]; // whole paise, rounded up
    const s = this.spent;
    this.spent = { day, month, dayPaise: (s.day === day ? s.dayPaise : 0) + paise, monthPaise: (s.month === month ? s.monthPaise : 0) + paise };
    try {
      mkdirSync(dirname(this.o.file), { recursive: true });
      writeFileSync(`${this.o.file}.tmp`, JSON.stringify(this.spent));
      renameSync(`${this.o.file}.tmp`, this.o.file);
    } catch {
      console.error("spend: could not save"); // the in-memory total still enforces the cap
    }
  }

  /** Paise spent today and this month, India time. */
  spentPaise(now = Date.now()): { day: number; month: number } {
    const s = this.spent;
    return { day: s.day === istDay(now) ? s.dayPaise : 0, month: s.month === istDay(now).slice(0, 7) ? s.monthPaise : 0 };
  }

  /** Which cap is reached, the month's first; null while both have room. */
  cap(now = Date.now()): "month" | "day" | null {
    const p = this.spentPaise(now);
    return p.month >= Math.round(this.o.monthCapInr * 100) ? "month" : p.day >= Math.round(this.o.capInr * 100) ? "day" : null;
  }

  capped(now = Date.now()): boolean {
    return this.cap(now) !== null;
  }
}
