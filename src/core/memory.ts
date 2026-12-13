// The owner's own record of what Trishar did, in ERIX and with its own reminders: what was
// asked, which tool, the result, and the yes or no (or that Guard's table let it run at once).
// One JSON line per entry, in a file on this computer that only this user can read. It holds
// lead names and message text, so it is never logged or sent on.
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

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

// Conversations, one file per session. The file name and the history page's link use a short id
// made from the session key, never the key itself: the key lets whoever holds it talk in that session.
export const sessionId = (key: string) => createHash("sha256").update(key).digest("hex").slice(0, 16);
export const SESSION_ID = /^[0-9a-f]{16}$/;
// `ms`: how long the turn took, speech to text and the whole answer, for finding slow turns. Times only.
export type Said = { at: string; said: string; reply: string; via: string; lang: string; did: Pick<Did, "tool" | "result" | "who">[]; ms?: { heard?: number; answered: number } };
export type SessionInfo = { id: string; started: string; last: string; turns: number; first: string };

// shortcut: one file per session that only grows and is read whole; trim or rotate it before long-term use.
export function keepTurn(dir: string, key: string, turn: Said): void {
  const line: Said = {
    ...turn,
    said: maskPhones(turn.said).slice(0, 300),
    reply: maskPhones(turn.reply).slice(0, 1000),
    did: turn.did.map(({ tool, result, who }) => ({ tool, result, ...(who ? { who: maskPhones(who).slice(0, 300) } : {}) })),
  };
  const file = join(dir, `${sessionId(key)}.jsonl`);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    appendFileSync(file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
    chmodSync(file, 0o600);
  } catch {
    console.error("history: could not be written"); // the turn itself still answers
  }
}

/** One session's turns, oldest first; null when there is no such session. A half-written line is skipped. */
export function turnsOf(dir: string, id: string): Said[] | null {
  if (!SESSION_ID.test(id)) return null;
  let lines: string[];
  try {
    lines = readFileSync(join(dir, `${id}.jsonl`), "utf8").split("\n");
  } catch (err) {
    if ((err as { code?: string }).code === "ENOENT") return null;
    throw err;
  }
  return lines.flatMap((l) => {
    try {
      return l ? [JSON.parse(l) as Said] : [];
    } catch {
      return [];
    }
  });
}

/** Every session with at least one turn, the most recent first. */
export function sessionList(dir: string): SessionInfo[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (err) {
    if ((err as { code?: string }).code === "ENOENT") return [];
    throw err;
  }
  return names
    .flatMap((n) => {
      const id = /^([0-9a-f]{16})\.jsonl$/.exec(n)?.[1];
      const turns = id ? (turnsOf(dir, id) ?? []) : [];
      return id && turns.length ? [{ id, started: turns[0].at, last: turns.at(-1)!.at, turns: turns.length, first: turns[0].said.slice(0, 80) }] : [];
    })
    .sort((a, b) => b.last.localeCompare(a.last));
}
