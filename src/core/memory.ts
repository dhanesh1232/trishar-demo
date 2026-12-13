// The owner's own record of what Trishar did, in ERIX and with its own reminders: what was
// asked, which tool, the result, and the yes or no (or that Guard's table let it run at once).
// One JSON line per entry, in a file on this computer that only this user can read. It holds
// lead names and message text, so it is never logged or sent on.
import { appendFileSync, chmodSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export type Did = {
  tool: string; // an ERIX tool, "connect" / "disconnect", or "reminder" (Trishar's own)
  // "question": Trishar asked the owner why to call or what to say, and proposed nothing yet.
  result: "read" | "question" | "asked" | "done" | "cancelled" | "removed" | "moved" | "undone" | "not_permitted" | "refused" | "failed";
  answer?: "yes" | "no" | "timeout"; // what the owner said to a read-back
  auto?: true; // done at once, as Guard's table allows, with no yes asked
  who?: string; // the lead
  what?: string; // the message, goal, note or stage; for a refusal, ERIX's sentence
};
export type Entry = Did & { at: string; asked: string };

/** A phone number never goes into the record in full: its last 3 digits stay. */
export const maskPhones = (text: string) => text.replace(/\+?\d[\d\s-]{6,}\d/g, (m) => `•••${m.replace(/\D/g, "").slice(-3)}`);

// shortcut: the file only grows (a few hundred bytes per action); trim or rotate it before long-term use.
export function record(file: string, asked: string, did: Did, now: Date): void {
  const entry: Entry = { at: now.toISOString(), asked: maskPhones(asked).slice(0, 300), ...did, what: did.what === undefined ? undefined : maskPhones(did.what).slice(0, 500) };
  try {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    chmodSync(file, 0o600);
  } catch {
    console.error("activity: could not be written"); // the action itself is not undone
  }
}

/** The newest entries first. A line that cannot be read is skipped. */
export function recent(file: string, limit = 50): Entry[] {
  let lines: string[];
  try {
    lines = readFileSync(file, "utf8").split("\n");
  } catch (err) {
    if ((err as { code?: string }).code === "ENOENT") return [];
    throw err;
  }
  const out: Entry[] = [];
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    if (!lines[i]) continue;
    try {
      out.push(JSON.parse(lines[i]));
    } catch {
      // a half-written line
    }
  }
  return out;
}
