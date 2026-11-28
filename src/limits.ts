// A per-visitor rate limit and a daily spend cap. Spend is an estimate that errs high:
// past the cap the app drops to text-only demo mode until midnight, India time.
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

export class Limits {
  private recent = new Map<string, number[]>(); // visitor -> turn times in the last minute
  private today = new Map<string, number>(); // visitor -> turns today
  private day = "";
  private spent = { day: "", inr: 0 };
  private o: { perMinute: number; perDay: number; capInr: number; file: string };

  constructor(o: { perMinute: number; perDay: number; capInr: number; file: string }) {
    this.o = o;
    try {
      this.spent = JSON.parse(readFileSync(o.file, "utf8"));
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
    const day = istDay(now);
    this.spent = { day, inr: (this.spent.day === day ? this.spent.inr : 0) + inr };
    try {
      mkdirSync(dirname(this.o.file), { recursive: true });
      writeFileSync(`${this.o.file}.tmp`, JSON.stringify(this.spent));
      renameSync(`${this.o.file}.tmp`, this.o.file);
    } catch {
      console.error("spend: could not save"); // the in-memory total still enforces the cap
    }
  }

  spentToday(now = Date.now()): number {
    return this.spent.day === istDay(now) ? this.spent.inr : 0;
  }

  capped(now = Date.now()): boolean {
    return this.spentToday(now) >= this.o.capInr;
  }
}
