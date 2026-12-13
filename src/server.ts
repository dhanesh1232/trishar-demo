import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie } from "hono/cookie";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { keepTurn, record, recent, sessionId, sessionList, turnsOf, type Did } from "./core/memory.ts";
import { claudeDown, claudeOn, namesReady, naming, spokenNames } from "./ai/claude.ts";
import { oneWord } from "./core/mouth.ts";
import { afterWake, askClaude, erixAction, fast, needsClaude, neutral, rules, understand, wantsConnect, type Understood } from "./core/intent.ts";
import { AppError, ReconnectError } from "./connectors/base.ts";
import { ConnectError, ErixConnector } from "./connectors/erix.ts";
import { demoCheck } from "./app/demo-check.ts";
import { erixSay, istDate, respond, type Customer, type Lang, type Reminder, type Reply, type Session } from "./core/flow.ts";
import { awaited, callCheck, erixFailed, erixPeople, erixTurn, level, recall, type ErixSession, type Turn } from "./core/guard.ts";
import { cost, Limits } from "./app/limits.ts";
import { whoami } from "./core/mark.ts";
import {
  BACKUPS, clipStream, firstAudio, getClip, parseVoice, retryClip, SpeechError, startSpeech, synthesize, transcribe, voice, voiceOn, voiceValid, warmLine, wholeClip,
  type Voice,
} from "./ai/sarvam.ts";

const num = (name: string, fallback: number) => {
  const v = Number(process.env[name] ?? fallback);
  if (Number.isFinite(v) && v >= 0) return v;
  console.error(`${name} is not a number; using ${fallback}`);
  return fallback;
};
const PORT = num("PORT", 3000);
const STORE_DIR = process.env.STORE_DIR || "store";
const STORE = `${STORE_DIR}/reminders.json`;
const ACTIVITY = `${STORE_DIR}/activity.jsonl`; // the owner's record of what Trishar did with ERIX
const HISTORY = `${STORE_DIR}/sessions`; // each session's conversation, one file per session
const MAX_AUDIO = 5 * 1024 * 1024;
const AUDIO_TYPES = new Set(["audio/webm", "audio/ogg", "audio/mp4", "audio/wav", "audio/x-wav", "audio/mpeg"]);
// A message, or the page saying that nobody answered a read-back in time.
const TurnBody = z.union([z.object({ text: z.string().trim().min(1).max(300) }), z.object({ timeout: z.literal(true) })]);

const SEED = "data/customers.json"; // read-only: the app never writes customers
let customers: Customer[] = JSON.parse(readFileSync(SEED, "utf8"));
const limits = new Limits({
  perMinute: num("TURNS_PER_MINUTE", 10),
  perDay: 200,
  capInr: num("DAILY_SPEND_CAP_INR", 200), // founder's pick, 28 Nov 2026
  monthCapInr: num("MONTHLY_SPEND_CAP_INR", 3000), // founder's pick, 13 Dec 2026: ₹200 a day, ₹3,000 a month
  file: `${STORE_DIR}/spend.json`,
});

function loadReminders(): Reminder[] {
  try {
    return JSON.parse(readFileSync(STORE, "utf8"));
  } catch (err) {
    if ((err as { code?: string }).code === "ENOENT") return [];
    throw err;
  }
}

// Write to a temp file, then rename: a crash mid-write never leaves a half file.
function saveReminders(add: Reminder[]): void {
  mkdirSync(STORE_DIR, { recursive: true });
  writeFileSync(`${STORE}.tmp`, JSON.stringify([...loadReminders(), ...add], null, 2));
  renameSync(`${STORE}.tmp`, STORE);
  // Strike's last state, verified: "Done" is said only when a fresh read finds every one.
  const kept = new Set(loadReminders().map((r) => r.id));
  if (!add.every((r) => kept.has(r.id))) throw new Error("save: reminders missing after writing");
}

// Undo: the same safe write, then a fresh read, so "taken back" is said only once they are gone.
// Returns what was removed, for the owner's record.
// A move, or undo of a move or removal: rows are written over their own id in place (a row that is
// gone is added back), then a fresh read must find each one exactly as written. Returns the rows as
// they were before.
function putReminders(rows: Reminder[]): Reminder[] {
  mkdirSync(STORE_DIR, { recursive: true });
  const all = loadReminders();
  const byId = new Map(rows.map((r) => [r.id, r]));
  const had = new Set(all.map((r) => r.id));
  writeFileSync(`${STORE}.tmp`, JSON.stringify([...all.map((r) => byId.get(r.id) ?? r), ...rows.filter((r) => !had.has(r.id))], null, 2));
  renameSync(`${STORE}.tmp`, STORE);
  const kept = new Map(loadReminders().map((r) => [r.id, r.at]));
  if (!rows.every((r) => kept.get(r.id) === r.at)) throw new Error("put: reminders not as written");
  return all.filter((r) => byId.has(r.id));
}

function removeReminders(ids: string[]): Reminder[] {
  mkdirSync(STORE_DIR, { recursive: true });
  const all = loadReminders();
  writeFileSync(`${STORE}.tmp`, JSON.stringify(all.filter((r) => !ids.includes(r.id)), null, 2));
  renameSync(`${STORE}.tmp`, STORE);
  if (loadReminders().some((r) => ids.includes(r.id))) throw new Error("undo: reminders still saved");
  return all.filter((r) => ids.includes(r.id));
}

// shortcut: sessions live in memory (lost on restart, one process only), fine for a demo; move to Postgres for real use.
type Sess = Session & { lang?: Lang; erix?: ErixSession; polled?: number };
const sessions = new Map<string, Sess>();
function remember(id: string, s: Sess): void {
  sessions.delete(id);
  sessions.set(id, s);
  if (sessions.size > 500) sessions.delete(sessions.keys().next().value!);
}
const busy = new Set<string>(); // sessions with a turn in flight
let resets = 0; // a turn that started before a reset must not write its old session back

// Behind a local tunnel (cloudflared) every request arrives from a private address, so the
// tunnel's client-IP header is used then. It can be faked on the LAN; the spend cap still holds.
const PRIVATE = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|::ffff:(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)|f[cd])/;
function visitor(c: Context): string {
  const ip = getConnInfo(c).remote.address ?? "unknown";
  const forwarded = c.req.header("cf-connecting-ip");
  return forwarded && PRIVATE.test(ip) ? forwarded : ip;
}

type Status = 400 | 403 | 404 | 409 | 413 | 415 | 422 | 429 | 500 | 502 | 503;
const fail = (c: Context, status: Status, error: string, code: string) => c.json({ success: false, error, code }, status);

// ERIX (Connect ERIX). Laptop only: the routes below and every ERIX tool answer only a request
// from this machine itself. TRISHAR_ERIX_REMOTE=true, and nothing else, opens them to a tunnel.
const erix = new ErixConnector({ apiBase: process.env.ERIX_API_BASE, connectUi: process.env.ERIX_CONNECT_UI });
const ERIX_REMOTE = process.env.TRISHAR_ERIX_REMOTE === "true";
const SID = /^[0-9a-f]{32}$/;
let listenPort = PORT; // the real port once listening
// Writing lead names in Telugu script asks Claude: it stops at the spend cap and its cost counts.
naming.allowed = () => !limits.capped();
naming.spent = (t) => limits.spend(cost.claude(t.input, t.output));
// The Telugu voice reads a lead's name from Telugu script; the screen keeps ERIX's spelling.
// Waits a moment for a name that is being written right now, never longer.
// ERIX and ECODrIx are said as one word.
const forVoice = async (speech: string, lang: Lang) => oneWord(lang === "te" ? (await namesReady(800), spokenNames(speech)) : speech, lang);
// From this machine itself: a loopback socket, a loopback Host, and none of the headers a
// tunnel or proxy adds (cloudflared also connects from 127.0.0.1).
const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1|::ffff:127\.\d+\.\d+\.\d+)$/;
function local(c: Context): boolean {
  const host = (c.req.header("host") ?? "").replace(/:\d+$/, "").toLowerCase();
  return (
    LOOPBACK.test(getConnInfo(c).remote.address ?? "") &&
    ["localhost", "127.0.0.1", "[::1]"].includes(host) &&
    !c.req.header("cf-connecting-ip") &&
    !c.req.header("x-forwarded-for") &&
    !c.req.header("forwarded")
  );
}
// The owner on the hosted site: past the passcode gate (deploy/Caddyfile), which gives the browser the
// trishar_gate cookie. The app checks that cookie itself too, so a proxy mistake never opens the owner's
// pages. Unset (the laptop), only a request from this machine is the owner.
const GATE = process.env.TRISHAR_GATE_TOKEN ?? "";
const PUBLIC_URL = (process.env.TRISHAR_PUBLIC_URL ?? "").replace(/\/+$/, ""); // e.g. https://trishar.ecodrix.com
function gated(c: Context): boolean {
  if (GATE.length < 32) return false; // never a short or missing token
  const got = Buffer.from(getCookie(c, "trishar_gate") ?? "");
  const want = Buffer.from(GATE);
  return got.length === want.length && timingSafeEqual(got, want);
}
const owner = (c: Context) => local(c) || gated(c);
const erixOpen = (c: Context) => ERIX_REMOTE || owner(c);

const app = new Hono();

// Which services are on, as booleans only, so the page can say what is missing.
let ready = false; // set by warmUp() once the first turn will be as quick as the rest

// For Docker's healthcheck: 200 once ready, 503 while warming up.
app.get("/api/health", (c) => c.json({ ready }, ready ? 200 : 503));

app.get("/api/status", (c) => {
  const capped = limits.capped();
  return c.json({
    success: true, voice: voiceOn && !capped, claude: claudeOn && !capped, capped, cap: limits.cap(), voiceMissing: !voiceOn, claudeMissing: !claudeOn,
    ready,
    voiceName: `${voice.model}/${voice.speaker}`,
    // Filler sounds to fetch ahead, so one plays without a network trip while Claude thinks.
    fillers: voiceOn && claudeOn && !capped ? (["te", "en"] as const).flatMap((l) => FILLERS[l].map((_, i) => `/api/filler/${l}/${i}`)) : [],
  });
});

// Pending follow-ups for the side panel, soonest due first: from ERIX when it is connected,
// else the demo's own customers. A phone leaves only as its last digits.
app.get("/api/pending", async (c) => {
  const now = new Date();
  const fromErix = erixOpen(c) && erix.status() !== "disconnected";
  let list = customers;
  let unreachable = false;
  if (fromErix) {
    try {
      // With the page's session, the leads on this list are known to it: no search before "message Ravi".
      const sid = c.req.header("x-session") ?? "";
      const s: Sess | undefined = SID.test(sid) ? (sessions.get(sid) ?? {}) : undefined;
      list = await erixPeople(erix, s ? (s.erix ??= {}) : {}, now);
      if (s) remember(sid, s);
    } catch {
      list = []; // the ERIX card says why; demo customers are never shown as ERIX's
      unreachable = true;
    }
  }
  const pending = list
    .filter((x) => x.followUp)
    .map((x) => ({ id: x.id, name: x.name, name_te: x.name_te === x.name ? "" : x.name_te, phoneLast4: x.phone.replace(/\D/g, "").slice(-4), due: istDate(now, x.dueInDays ?? 0) }))
    .sort((a, b) => a.due.localeCompare(b.due));
  return c.json({ success: true, pending, source: fromErix ? "erix" : "demo", unreachable });
});

// Starts the demo again: saved reminders cleared, conversations forgotten, customers re-read
// from the seed. The spend total stays, so a reset never lifts the daily cap. The session
// header keeps other sites' forms from triggering it. Laptop only: another device on the Wi-Fi never deletes.
app.post("/api/reset", (c) => {
  if (!owner(c)) return fail(c, 403, "Reset is only for the owner: on the laptop that runs Trishar, or signed in with the passcode.", "LOCAL_ONLY");
  if (!/^[0-9a-f]{32}$/.test(c.req.header("x-session") ?? "")) return fail(c, 400, "Missing or bad session id. Reload the page.", "BAD_SESSION");
  if (limits.take(visitor(c))) return fail(c, 429, "Too many requests. Please wait a minute and try again.", "RATE_LIMITED");
  try {
    const seed: Customer[] = JSON.parse(readFileSync(SEED, "utf8")); // read first: a bad seed deletes nothing
    rmSync(STORE, { force: true });
    customers = seed;
  } catch {
    console.error("reset: failed");
    return fail(c, 500, "Could not reset the demo. Try again.", "RESET_FAILED");
  }
  sessions.clear();
  resets++;
  console.log("demo reset");
  return c.json({ success: true });
});

// Saved reminders, oldest first. Laptop only: they hold customer names, and the phone on the Wi-Fi is another device.
app.get("/api/reminders", (c) => {
  if (!owner(c)) return fail(c, 403, "Saved reminders show only to the owner: on the laptop that runs Trishar, or signed in with the passcode.", "LOCAL_ONLY");
  try {
    return c.json({ success: true, reminders: loadReminders() });
  } catch {
    console.error("reminders: unreadable");
    return fail(c, 500, "Could not read saved reminders.", "STORE_READ_FAILED");
  }
});

// One turn: typed text (JSON) or a voice clip (multipart "audio") in; the reply text and the
// id of its audio out. The audio is made while the browser asks for it. When the phrase needs
// Claude, the answer is NDJSON: a first line at once ({thinking, heard, filler}), then the reply.
app.post(
  "/api/turn",
  bodyLimit({ maxSize: MAX_AUDIO + 64 * 1024, onError: (c) => fail(c, 413, "That recording is too long. Keep it under 15 seconds.", "TOO_LARGE") }),
  async (c) => {
    const sid = c.req.header("x-session") ?? "";
    if (!/^[0-9a-f]{32}$/.test(sid)) return fail(c, 400, "Missing or bad session id. Reload the page.", "BAD_SESSION");
    if (!ready) return fail(c, 503, "Trishar is getting ready. Try again in a few seconds.", "NOT_READY");
    if (busy.has(sid)) return fail(c, 409, "Still working on your last message.", "BUSY");
    const refused = limits.take(visitor(c));
    if (refused) {
      const wait = refused === "minute" ? "Please wait a minute and try again." : "Today's limit for this device is used up. Try again tomorrow.";
      return fail(c, 429, `Too many messages. ${wait}`, "RATE_LIMITED");
    }
    busy.add(sid);
    let pending: Promise<unknown> = Promise.resolve();
    const release = () => busy.delete(sid);
    try {
      return await turn(c, sid, (p) => (pending = p));
    } finally {
      // A streamed turn is still working after its response starts; the lock waits for it.
      pending.then(release, release);
    }
  },
);

async function turn(c: Context, sid: string, hold: (work: Promise<unknown>) => void) {
  const capped = limits.capped();
  const notices: string[] = [];
  const capWord = limits.cap() === "month" ? "This month's spend limit" : "Today's spend limit";
  if (capped) notices.push(`${capWord} is reached, so Trishar is in text-only demo mode until ${limits.cap() === "month" ? "the 1st" : "midnight"}.`);

  let text = "";
  let timedOut = false;
  let voiced = false;
  const began = Date.now();
  let heardMs = 0; // speech to text
  if ((c.req.header("content-type") ?? "").startsWith("multipart/form-data")) {
    if (!voiceOn) return fail(c, 400, "Voice is off because SARVAM_API_KEY is missing. Please type instead.", "VOICE_OFF");
    if (capped) return fail(c, 400, `${capWord} is reached. Please type instead.`, "CAPPED");
    const form = await c.req.parseBody();
    const audio = form.audio;
    if (!(audio instanceof File) || audio.size === 0) return fail(c, 400, "No recording reached me. Please try again.", "BAD_AUDIO");
    const type = audio.type.split(";")[0];
    if (!AUDIO_TYPES.has(type)) return fail(c, 415, "This browser records in a format I can't read. Please type instead.", "BAD_AUDIO_TYPE");
    limits.spend(cost.stt());
    try {
      text = (await transcribe(new Blob([await audio.arrayBuffer()], { type }))).text;
    } catch (err) {
      const why = err instanceof SpeechError ? err.message : "failed";
      console.error(`stt: ${why}`);
      return why === "timed out"
        ? fail(c, 502, "The speech service is slow right now. Tap Retry, or type instead.", "STT_TIMEOUT")
        : fail(c, 502, "The speech service didn't answer. Tap Retry, or type instead.", "STT_FAILED");
    }
    // Hands-free: the page sends all the speech it hears. Only speech that starts with the wake
    // word goes on to the brain; the rest stops here and is never logged or kept.
    if (form.wake === "1") {
      const rest = afterWake(text);
      if (rest === null) return c.json({ success: true, ignored: true });
      if (!rest) return c.json({ success: true, woke: true }); // only "Trishar": the page listens for the request
      text = rest;
    }
    if (!text) return fail(c, 422, "I couldn't hear any words. Tap the mic and speak again.", "NO_SPEECH");
    voiced = true;
    heardMs = Date.now() - began;
  } else {
    const parsed = TurnBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return fail(c, 400, "Please send a message of 1 to 300 characters.", "BAD_TEXT");
    if ("timeout" in parsed.data) timedOut = true;
    else text = parsed.data.text;
  }

  const now = new Date();
  const s: Sess = sessions.get(sid) ?? {};
  const started = resets;
  // ERIX takes part only for a request from this computer, and only once it was connected.
  const open = erixOpen(c);
  const withErix = open && erix.status() !== "disconnected";
  if (timedOut && !(withErix && s.erix?.pending)) return fail(c, 409, "Nothing was waiting for an answer.", "NOTHING_WAITING");
  const answer = async (): Promise<{ status: 200 | 409 | 500; body: object }> => {
    const from = Date.now();
    // "ok" or "yes" carries no language, and neither does the answer to "why should I call?":
    // keep the one the owner was already using.
    const lang: Lang = s.lang && (timedOut || neutral(text) || s.erix?.asking) ? s.lang : rules(text, now).lang;
    const dids: Did[] = []; // what this turn did, for its session's history
    const note = (did: Did) => (dids.push(did), record(ACTIVITY, text || "(no answer)", did, now));
    const fixed = (key: string, more: Partial<Turn> = {}): Turn => ({ reply: erixSay(lang, key), lang, via: "rules", listen: null, tokens: { input: 0, output: 0 }, ...more });
    let t: Turn | null = null; // ERIX's answer to this turn, when it has one
    let connect = false;
    let people = customers; // who Trishar's own list and reminders are about
    let own: Understood | null = null;
    // Connected already, with Claude to answer: "which workspace is connected?" is a question
    // for ERIX, not a request to sign in again.
    const asksErix = open && erix.status() === "connected" && claudeOn && !claudeDown() && !capped;
    if (!timedOut && wantsConnect(text, [erix.name, ...erix.heardAs]) && !asksErix) {
      connect = open && erix.status() !== "connected";
      t = fixed(!open ? "laptopOnly" : connect ? "connecting" : "connected");
    } else if (withErix) {
      try {
        if (erix.status() === "reconnect") throw new ReconnectError();
        const quick = timedOut ? null : fast(text, now);
        // Trishar's own flow keeps the clear list and reminder phrases, and a reminder that is
        // waiting for its yes. Without Claude it keeps everything, read by the keyword rules.
        // A bare yes, no or ok with nothing of Trishar's own waiting answers the conversation:
        // Claude reads it there, with what was said before. It can confirm nothing.
        const ownQuick = quick && quick.intent !== "confirm" && quick.intent !== "cancel";
        const mine = !timedOut && !awaited(s.erix, now) && Boolean(s.proposal || ownQuick || capped || !claudeOn || claudeDown());
        if (!mine) t = await erixTurn(erix, (s.erix ??= {}), timedOut ? { timeout: true } : { text }, lang, now, !capped, note);
        if (t?.intent) own = { intent: t.intent, via: t.via ?? "claude", tokens: t.tokens };
        if (own || (mine && (!quick || quick.intent === "list_pending" || quick.intent === "set_reminder"))) {
          people = await erixPeople(erix, (s.erix ??= {}), now);
          note({ tool: "erix_crm_followups_due", result: "read" });
          t = null;
        }
      } catch (err) {
        t = await erixFailed(err, lang, note);
        if (own?.tokens) (t.tokens.input += own.tokens.input), (t.tokens.output += own.tokens.output); // Claude was used before ERIX failed
      }
    }
    const u = t ? null : (own ?? (await understand(text, now, Boolean(s.proposal), !capped)));
    if (resets !== started) return { status: 409, body: { success: false, error: "The demo was reset. Please ask again.", code: "RESET" } };
    // ERIX is not connected and the owner asks for what only ERIX does (a WhatsApp, a call, a note,
    // a stage): Trishar says so and offers Connect ERIX, instead of its own help line. Nothing is sent.
    let offerConnect = false;
    if (u && !withErix && !timedOut && u.intent.intent === "unknown" && erixAction(text)) {
      t = fixed(open ? "needsErix" : "laptopOnly", { via: u.via, tokens: u.tokens ?? { input: 0, output: 0 } });
      offerConnect = open;
    }
    const tokens = t?.tokens ?? u?.tokens;
    if (tokens) limits.spend(cost.claude(tokens.input, tokens.output));
    if (u?.notice) notices.push(u.notice);
    if (claudeOn && claudeDown()) notices.push("Claude isn't answering right now, so Trishar is using its quick rules.");

    let saved = 0;
    let undone = 0;
    let removed = 0;
    let moved = 0;
    let reply: Reply;
    let said = lang; // the language the reply is spoken in
    if (t) {
      reply = t.reply;
      said = t.lang;
    } else {
      if (s.lang && neutral(text)) u!.intent.lang = s.lang;
      said = u!.intent.lang;
      try {
        const names = (r: Reminder[]) => r.map((x) => x.customerName).join(", ");
        const remove = (ids: string[]) => {
          const gone = removeReminders(ids);
          undone = ids.length;
          note({ tool: "reminder", result: "undone", who: names(gone) });
        };
        // A question about saved reminders is answered from the list read now; unreadable means "can't tell".
        // A new reminder is checked against it, so the same person and time is not saved twice.
        let onFile: Reminder[] | undefined;
        if (u!.intent.intent === "reminders" || u!.intent.intent === "set_reminder") {
          try {
            onFile = loadReminders();
          } catch {
            console.error("reminders: unreadable");
          }
        }
        reply = respond(u!.intent, s, now, people, (r) => {
          saveReminders(r);
          saved = r.length;
          // After a read-back the owner's yes saved it; otherwise Guard's table let it run at once.
          note({ tool: "reminder", result: "done", who: names(r), ...(u!.intent.intent === "confirm" ? { answer: "yes" as const } : { auto: true as const }) });
        }, {
          remove,
          atOnce: level("reminder") === "ALLOW",
          saved: onFile,
          said: text,
          // Removing a saved reminder runs at once only while Guard's table allows it (it has an undo).
          drop:
            level("reminder_remove") === "ALLOW"
              ? (ids) => {
                  const gone = removeReminders(ids);
                  removed = gone.length;
                  note({ tool: "reminder", result: "removed", who: names(gone), auto: true });
                  return gone;
                }
              : undefined,
          // Moving a saved reminder runs at once only while Guard's table allows it (undo puts the old time back).
          move:
            level("reminder_update") === "ALLOW"
              ? (rows) => {
                  const before = putReminders(rows);
                  moved = rows.length;
                  note({ tool: "reminder", result: "moved", who: names(rows), ...(u!.intent.intent === "confirm" ? { answer: "yes" as const } : { auto: true as const }) });
                  return before;
                }
              : undefined,
          restore: (rows) => {
            putReminders(rows);
            undone = rows.length;
            note({ tool: "reminder", result: "undone", who: names(rows) });
          },
        });
      } catch {
        if (u!.intent.intent === "reminders" && u!.intent.to) {
          console.error("move: failed");
          return { status: 500, body: { success: false, error: "I couldn't move the reminders, so they keep their old time. Please ask again.", code: "MOVE_FAILED" } };
        }
        if (u!.intent.intent === "reminders") {
          console.error("remove: failed");
          return { status: 500, body: { success: false, error: "I couldn't remove the reminders, so they are still saved. Please ask again.", code: "REMOVE_FAILED" } };
        }
        if (u!.intent.intent === "undo") {
          console.error("undo: failed");
          return { status: 500, body: { success: false, error: "I couldn't take the reminders back, so they are still saved. Please say undo again.", code: "UNDO_FAILED" } };
        }
        console.error("save: failed");
        const again = s.proposal ? "Please say yes again." : "Please ask again.";
        return { status: 500, body: { success: false, error: `I couldn't save the reminders, so nothing was saved. ${again}`, code: "SAVE_FAILED" } };
      }
      // Without ERIX the list is the demo's own: the owner hears these are sample customers.
      if (!withErix && u!.intent.intent === "list_pending") {
        const told = erixSay(said, "sample");
        reply = { display: `${reply.display} ${told.display}`, speech: `${reply.speech} ${told.speech}` };
      }
    }
    s.lang = said;
    if (withErix && !timedOut) recall((s.erix ??= {}), text, reply.display);
    remember(sid, s);

    let speechId: string | null = null;
    if (voiceOn && !capped && reply.speech) {
      speechId = startSpeech(await forVoice(reply.speech, said), said);
      limits.spend(cost.tts(reply.speech.length, voice.model));
    }
    const body = {
      success: true,
      heard: text,
      voiced,
      display: reply.display,
      speechId,
      lang: said,
      awaitingConfirm: Boolean(s.proposal || s.erix?.pending),
      // The read-back as data, for the plan card: who and when, no phone numbers.
      plan: s.proposal ? { at: s.proposal.at, customers: s.proposal.customers.map(({ id, name, name_te }) => ({ id, name, name_te })) } : null,
      saved: saved > 0,
      savedCount: saved,
      undone: undone > 0,
      removed,
      moved,
      via: t?.via ?? u!.via,
      notice: notices.join(" ") || null,
      // ERIX: what was read back or done (for its card), and what the page does next.
      erix: t ? { ask: t.ask ?? null, done: t.done ?? null, callId: t.callId ?? null } : null,
      listen: t?.listen ?? null,
      connect,
      offerConnect, // the page shows a Connect ERIX button under the reply
    };
    // Times only, for the latency of a live turn: what was said never goes to the log.
    console.log(`turn: ${voiced ? `heard in ${heardMs} ms, ` : ""}answered in ${Date.now() - from} ms (${body.via})`);
    keepTurn(HISTORY, sid, {
      at: now.toISOString(),
      said: timedOut ? "(no answer)" : text,
      reply: reply.display,
      via: body.via,
      lang: said,
      did: dids,
      ms: { ...(voiced ? { heard: heardMs } : {}), answered: Date.now() - from },
    });
    return { status: 200, body };
  };

  if (capped || timedOut || !needsClaude(text, now)) {
    const { status, body } = await answer();
    return c.json(body, status);
  }
  // Claude takes a second or two: the first line goes out now, so the page shows what it heard
  // and plays a short "హా…" meanwhile. Keyword-rule phrases never get one.
  const filler = voiceOn ? fillerFor(s, rules(text, now).lang) : null;
  const work = answer();
  hold(work);
  const line = (o: object) => new TextEncoder().encode(`${JSON.stringify(o)}\n`);
  return c.body(
    new ReadableStream({
      async start(ctl) {
        ctl.enqueue(line({ thinking: true, heard: text, voiced, filler }));
        ctl.enqueue(line((await work).body));
        ctl.close();
      },
    }),
    200,
    { "content-type": "application/x-ndjson", "cache-control": "no-store" },
  );
}

// Short sounds played while Claude thinks, in the voice in use: made once, kept on disk.
const FILLERS: Record<Lang, string[]> = { te: ["హా…", "ఒక్క నిమిషం…", "హా, చూస్తాను…"], en: ["Hmm…", "One moment…", "Let me check…"] };
const fillerFile = (lang: Lang, i: number) => `${STORE_DIR}/fillers/${voice.model.replace(/\W+/g, "-")}--${voice.speaker}/${lang}-${i}.mp3`;

function fillerFor(s: Session, lang: Lang): string {
  const n = FILLERS[lang].length;
  let i = Math.floor(Math.random() * n);
  if (i === s.last?.filler) i = (i + 1) % n; // never the same sound twice in a row
  s.last = { ...s.last, filler: i };
  return `/api/filler/${lang}/${i}`;
}

// One filler sound as MP3.
app.get("/api/filler/:lang/:i", async (c) => {
  const lang = c.req.param("lang") as Lang;
  const i = Number(c.req.param("i"));
  const text = Object.hasOwn(FILLERS, lang) ? FILLERS[lang][i] : undefined;
  if (!text) return fail(c, 404, "No such sound.", "NO_FILLER");
  if (!voiceOn) return fail(c, 400, "Voice is off because SARVAM_API_KEY is missing.", "VOICE_OFF");
  try {
    return audioBody(c, await cachedTts(fillerFile(lang, i), text, lang, voice));
  } catch {
    return fail(c, 502, "Couldn't make the sound.", "TTS_FAILED");
  }
});

// A reply's audio as MP3. Plays while it is still being made; byte ranges (Safari) are
// answered once the clip is complete. A failed clip is tried again on the next request.
app.get("/api/speech/:id", async (c) => {
  const clip = getClip(c.req.param("id"));
  if (!clip) return fail(c, 404, "This reply's audio has expired.", "NO_CLIP");
  if (retryClip(clip)) limits.spend(cost.tts(clip.text.length, voice.model));
  if (c.req.header("range")) {
    try {
      return audioBody(c, await wholeClip(clip));
    } catch {
      return fail(c, 502, "The voice reply failed. The text is on screen.", "TTS_FAILED");
    }
  }
  await firstAudio(clip);
  if (clip.error && !clip.chunks.length) return fail(c, 502, "The voice reply failed. The text is on screen.", "TTS_FAILED");
  return c.body(clipStream(clip), 200, AUDIO_HEADERS);
});

const AUDIO_HEADERS = { "content-type": "audio/mpeg", "cache-control": "no-store", "accept-ranges": "bytes" };
// Whole audio, or the byte range asked for (Safari will not play media without ranges).
function audioBody(c: Context, buf: Buffer) {
  const all = buf as Uint8Array<ArrayBuffer>; // Node buffers here are never shared memory
  const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header("range") ?? "");
  if (!range) return c.body(all, 200, AUDIO_HEADERS);
  const start = range[1] ? Number(range[1]) : Math.max(0, all.length - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), all.length - 1) : all.length - 1;
  if (start >= all.length || start > end) return c.body(null, 416, { "content-range": `bytes */${all.length}` });
  return c.body(all.subarray(start, end + 1), 206, { ...AUDIO_HEADERS, "content-range": `bytes ${start}-${end}/${all.length}` });
}

// The /voices page's samples: fixed texts from public/voices/manifest.json in a listed voice,
// made on first play and kept on disk. The fixed list bounds what the page can ever cost.
// A sample's lang is te or en, as Trishar speaks, or another Indian language Sarvam speaks (hi, ta,
// ml, kn): those are heard on this page only, sent to Sarvam as e.g. hi-IN.
type Manifest = { generated: string; replies: { id: string; lang: string; text: string }[]; voices: { value: string }[] };
const SAMPLE_ONLY = new Set(["hi", "ta", "ml", "kn"]);
let manifest: Manifest | null = null;
try {
  manifest = JSON.parse(readFileSync("public/voices/manifest.json", "utf8"));
} catch {
  console.error("voices: no manifest; run scripts/voices.ts to build the /voices page");
}
const making = new Map<string, Promise<Buffer>>();

/** TTS audio kept on disk: read it, or make it once even when asked for twice at the same time. */
function cachedTts(file: string, text: string, lang: Lang, v: Voice, extra: Record<string, unknown> = {}): Promise<Buffer> {
  try {
    return Promise.resolve(readFileSync(file));
  } catch {
    // not made yet
  }
  let job = making.get(file);
  if (!job) {
    if (limits.capped()) return Promise.reject(new SpeechError("capped"));
    job = makeSample(file, text, lang, v, extra);
    making.set(file, job);
    job.then(() => making.delete(file), () => making.delete(file));
    limits.spend(cost.tts(text.length, v.model));
  }
  return job;
}

async function makeSample(file: string, text: string, lang: Lang, v: Voice, extra: Record<string, unknown>): Promise<Buffer> {
  const { res, stop } = await synthesize(text, lang, v, extra);
  try {
    const audio = Buffer.from(await res.arrayBuffer());
    mkdirSync(file.slice(0, file.lastIndexOf("/")), { recursive: true });
    writeFileSync(file, audio);
    return audio;
  } finally {
    stop();
  }
}

// One sample of the voices page as MP3, e.g. ?voice=bulbul:v3/anand&reply=list-te.
app.get("/api/voice-sample", async (c) => {
  const v = parseVoice(c.req.query("voice") ?? "");
  const reply = manifest?.replies.find((r) => r.id === c.req.query("reply"));
  if (!manifest || !v || !reply || !manifest.voices.some((x) => x.value === `${v.model}/${v.speaker}`)) {
    return fail(c, 404, "Unknown voice or sample.", "NO_SAMPLE");
  }
  if (!voiceOn) return fail(c, 400, "Voice is off because SARVAM_API_KEY is missing.", "VOICE_OFF");
  const file = `${STORE_DIR}/voices/${manifest.generated.replace(/\D/g, "")}/${v.model.replace(/\W+/g, "-")}--${v.speaker}--${reply.id}.mp3`;
  try {
    const other = SAMPLE_ONLY.has(reply.lang);
    return audioBody(c, await cachedTts(file, reply.text, reply.lang === "te" ? "te" : "en", v, other ? { language_code: `${reply.lang}-IN` } : {}));
  } catch (err) {
    const why = err instanceof SpeechError ? err.message : "failed";
    if (why === "capped") return fail(c, 429, `${limits.cap() === "month" ? "This month's" : "Today's"} spend limit is reached.`, "CAPPED");
    console.error(`voice sample: ${why}`);
    return fail(c, 502, "Couldn't make this sample. Tap play again.", "TTS_FAILED");
  }
});

// The ERIX card: connected or not, and when connected the workspace and what the owner
// allowed, read fresh from ERIX. No token ever leaves the server.
app.get("/api/connections/erix", async (c) => {
  c.header("cache-control", "no-store");
  if (!erixOpen(c)) return c.json({ success: true, available: false, state: "disconnected" });
  if (erix.status() !== "connected") return c.json({ success: true, available: true, state: erix.status() });
  try {
    const me = await whoami(erix);
    if (!me) throw new AppError(0);
    return c.json({ success: true, available: true, state: "connected", workspace: me.workspace, actingAs: me.actingAs, permissions: me.scopes, limits: me.limits });
  } catch (err) {
    if (err instanceof ReconnectError) return c.json({ success: true, available: true, state: "reconnect" });
    console.error(`erix: ${err instanceof AppError ? `HTTP ${err.status}` : "failed"}`);
    return c.json({ success: true, available: true, state: "connected", unreachable: true });
  }
});

// Starts sign-in: the page opens the address this answers. The session header keeps other
// sites' forms from starting or ending a connection.
app.post("/api/connections/erix/:action{connect|disconnect}", (c) => {
  if (!SID.test(c.req.header("x-session") ?? "")) return fail(c, 400, "Missing or bad session id. Reload the page.", "BAD_SESSION");
  if (!erixOpen(c)) return fail(c, 403, "ERIX is only for the owner: on the laptop that runs Trishar, or signed in with the passcode.", "LOCAL_ONLY");
  if (limits.take(visitor(c))) return fail(c, 429, "Too many requests. Please wait a minute and try again.", "RATE_LIMITED");
  if (c.req.param("action") === "connect") {
    // ERIX sends the owner back to the address the sign-in started from: the hosted site's own address for
    // a browser past the passcode gate (it must be registered in ERIX character for character), else the
    // laptop's loopback, as before (a tunnel opened by TRISHAR_ERIX_REMOTE still comes back to the laptop).
    if (local(c) || !gated(c)) return c.json({ success: true, url: erix.connect(`http://127.0.0.1:${listenPort}/erix/callback`) });
    if (!PUBLIC_URL) return fail(c, 409, "ERIX can't connect here yet: TRISHAR_PUBLIC_URL is not set on this server.", "NO_PUBLIC_URL");
    return c.json({ success: true, url: erix.connect(`${PUBLIC_URL}/erix/callback`) });
  }
  erix.disconnect();
  for (const s of sessions.values()) delete s.erix; // nothing read back before can be confirmed after
  record(ACTIVITY, "Disconnect (button)", { tool: "disconnect", result: "done" }, new Date());
  console.log("erix: disconnected");
  return c.json({ success: true });
});

// The owner's record of what Trishar did with ERIX, newest first. It holds lead names and
// message text, so it is shown only on this computer.
app.get("/api/activity", (c) => {
  c.header("cache-control", "no-store");
  if (!erixOpen(c)) return c.json({ success: true, available: false, entries: [] });
  try {
    return c.json({ success: true, available: true, entries: recent(ACTIVITY) });
  } catch {
    console.error("activity: unreadable");
    return fail(c, 500, "Could not read the activity record.", "STORE_READ_FAILED");
  }
});

// The result of the call this session started. The page asks every few seconds; `done` comes
// with the spoken result, and with the note offer when notes are allowed.
app.get("/api/erix/call", async (c) => {
  c.header("cache-control", "no-store");
  const sid = c.req.header("x-session") ?? "";
  if (!SID.test(sid)) return fail(c, 400, "Missing or bad session id. Reload the page.", "BAD_SESSION");
  if (!erixOpen(c)) return fail(c, 403, "ERIX is only for the owner: on the laptop that runs Trishar, or signed in with the passcode.", "LOCAL_ONLY");
  const s = sessions.get(sid);
  if (!s?.erix?.call) return fail(c, 404, "No call is being followed.", "NO_CALL");
  const now = new Date();
  // Not more often than every 2 seconds, and never while a turn of this session is running.
  if (busy.has(sid) || now.getTime() - (s.polled ?? 0) < 2000) return c.json({ success: true, done: false });
  s.polled = now.getTime();
  busy.add(sid);
  try {
    const lang = s.lang ?? "en";
    const t = await callCheck(erix, s.erix, lang, now, (did) => record(ACTIVITY, "(call result)", did, now));
    if (!t) return c.json({ success: true, done: false });
    if (t.tokens.input) limits.spend(cost.claude(t.tokens.input, t.tokens.output));
    recall(s.erix, "", t.reply.display);
    let speechId: string | null = null;
    if (voiceOn && !limits.capped()) {
      speechId = startSpeech(await forVoice(t.reply.speech, lang), lang);
      limits.spend(cost.tts(t.reply.speech.length, voice.model));
    }
    return c.json({
      success: true, done: true, display: t.reply.display, speechId, lang, awaitingConfirm: Boolean(s.erix.pending),
      erix: { ask: t.ask ?? null, done: null, callId: null }, listen: t.listen,
    });
  } finally {
    busy.delete(sid);
  }
});

// ERIX sends the browser back here after the owner pressed Allow or Deny. Whatever
// TRISHAR_ERIX_REMOTE says, only the owner is accepted: this machine, or past the passcode gate.
const notice = (text: string, ok: boolean) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Trishar and ERIX</title>
<style>body{margin:0;min-height:100dvh;display:grid;place-items:center;font:16px/1.5 Inter,system-ui,sans-serif;background:#f6f6f3;color:#15201c}main{max-width:420px;margin:24px;padding:24px;background:#fff;border-radius:14px;box-shadow:0 1px 2px rgb(15 23 20/6%),0 6px 16px rgb(15 23 20/8%)}b{display:block;margin-bottom:8px;color:${ok ? "#1d7a45" : "#b42318"}}a{display:inline-block;margin-top:16px;color:#0a7768}@media(prefers-color-scheme:dark){body{background:#0f1412;color:#e9eeeb}main{background:#171d1b}b{color:${ok ? "#4cc583" : "#ff8a80"}}a{color:#2bb39f}}</style>
<main><b>${ok ? "ERIX connected ✓" : "ERIX is not connected"}</b>${text}<br><a href="/">Back to Trishar</a></main>${
  // Connected: back to Trishar without a tap. The tab Trishar opened closes itself; one that cannot goes to the page.
  ok ? '<script>setTimeout(function(){window.close();setTimeout(function(){location.replace("/")},300)},1500)</script>' : ""
}`;
app.get("/erix/callback", async (c) => {
  c.header("cache-control", "no-store");
  c.header("referrer-policy", "no-referrer");
  if (!owner(c)) return c.html(notice("Open this on the laptop that runs Trishar, or sign in with the passcode first.", false), 403);
  try {
    await erix.finish(new URL(c.req.url).searchParams);
    record(ACTIVITY, "Connect ERIX", { tool: "connect", result: "done" }, new Date());
    console.log("erix: connected");
    return c.html(notice("Taking you back to Trishar…", true));
  } catch (err) {
    console.error(`erix: sign-in ${err instanceof ConnectError ? err.code : err instanceof AppError ? `HTTP ${err.status}` : "failed"}`);
    return c.html(notice(err instanceof ConnectError ? err.message : "ERIX did not answer, so nothing was connected. Press Connect ERIX to try again.", false), 400);
  }
});

// The answers for `npm run demo-check`. Only for this computer, whatever TRISHAR_ERIX_REMOTE
// says: it names the workspace and spends a little on the voice and Claude checks.
app.post("/api/demo-check", async (c) => {
  c.header("cache-control", "no-store");
  if (!SID.test(c.req.header("x-session") ?? "")) return fail(c, 400, "Missing or bad session id.", "BAD_SESSION");
  if (!owner(c)) return fail(c, 403, "The demo check is only for the owner: on the laptop that runs Trishar, or signed in with the passcode.", "LOCAL_ONLY");
  if (limits.take(visitor(c))) return fail(c, 429, "Too many requests. Please wait a minute and try again.", "RATE_LIMITED");
  if (!ready) return fail(c, 503, "Trishar is getting ready. Try again in a few seconds.", "NOT_READY");
  const checks = await demoCheck(erix, { live: c.req.query("live") === "1", capped: limits.capped(), spend: (inr) => limits.spend(inr) });
  return c.json({ success: true, checks });
});

app.get("/voices", (c) => c.redirect("/voices.html"));
// The mic just opened: open the line to Sarvam while the owner speaks (see warmLine). Free, no key sent.
app.post("/api/warm", (c) => {
  if (!/^[0-9a-f]{32}$/.test(c.req.header("x-session") ?? "")) return fail(c, 400, "Missing or bad session id. Reload the page.", "BAD_SESSION");
  if (voiceOn) warmLine();
  return c.json({ success: true });
});

// This tab's conversation, drawn again after a reload. Only the holder of the session key gets it.
app.get("/api/history", (c) => {
  const key = c.req.header("x-session") ?? "";
  if (!/^[0-9a-f]{32}$/.test(key)) return fail(c, 400, "Missing or bad session id. Reload the page.", "BAD_SESSION");
  c.header("cache-control", "no-store");
  try {
    return c.json({ success: true, id: sessionId(key), turns: turnsOf(HISTORY, sessionId(key)) ?? [] });
  } catch {
    console.error("history: unreadable");
    return fail(c, 500, "The earlier conversation couldn't be read. New messages still work.", "HISTORY_UNREADABLE");
  }
});

// Every session's conversation, for the history page. Laptop only: it holds every visitor's words.
const historyHeaders = (c: Context) => {
  c.header("cache-control", "no-store");
  c.header("x-robots-tag", "noindex");
  c.header("referrer-policy", "no-referrer");
};
app.get("/api/sessions", (c) => {
  if (!owner(c)) return fail(c, 403, "Session history is only for the owner: on the laptop that runs Trishar, or signed in with the passcode.", "LOCAL_ONLY");
  historyHeaders(c);
  try {
    return c.json({ success: true, sessions: sessionList(HISTORY) });
  } catch {
    console.error("history: unreadable");
    return fail(c, 500, "Session history couldn't be read. Reload the page.", "HISTORY_UNREADABLE");
  }
});
app.get("/api/sessions/:id", (c) => {
  if (!owner(c)) return fail(c, 403, "Session history is only for the owner: on the laptop that runs Trishar, or signed in with the passcode.", "LOCAL_ONLY");
  historyHeaders(c);
  let turns;
  try {
    turns = turnsOf(HISTORY, c.req.param("id"));
  } catch {
    console.error("history: unreadable");
    return fail(c, 500, "This session couldn't be read. Reload the page.", "HISTORY_UNREADABLE");
  }
  if (!turns) return fail(c, 404, "No session with this id.", "NOT_FOUND");
  return c.json({ success: true, id: c.req.param("id"), turns });
});
// The history page: the list at /sessions, one session at /sessions/<id>. The page reads its data from the routes above.
const sessionsPage = (c: Context) => {
  if (!owner(c)) return c.text("Session history is only for the owner: on the laptop that runs Trishar, or signed in with the passcode.", 403);
  historyHeaders(c);
  return c.html(readFileSync("public/sessions.html", "utf8"));
};
app.get("/sessions", sessionsPage);
app.get("/sessions/:id", sessionsPage);
// Connected apps: ERIX's connection, what the owner allowed in it, and what Trishar did, in English.
// Laptop only, like the data it reads.
app.get("/apps", (c) => {
  if (!owner(c)) return c.text("Connected apps are only for the owner: on the laptop that runs Trishar, or signed in with the passcode.", 403);
  historyHeaders(c);
  return c.html(readFileSync("public/apps.html", "utf8"));
});

app.use("/*", serveStatic({ root: "./public" }));

// IPv4 on purpose. ERIX returns the owner to http://127.0.0.1:<port>/erix/callback, and WSL2
// passes Windows' 127.0.0.1 only to an IPv4 listener: Node's default ("::") is reachable from
// a Windows browser as localhost, not as 127.0.0.1.
serve({ fetch: app.fetch, port: PORT, hostname: "0.0.0.0" }, (info) => {
  listenPort = info.port;
  console.log(`Trishar on http://localhost:${info.port}`);
  console.log(`erix: ${erix.status()} (${erix.apiBase})`);
  if (ERIX_REMOTE) console.warn("erix: TRISHAR_ERIX_REMOTE=true, so anyone who can open this page through a tunnel can use the ERIX connection");
  if (GATE) console.log(`owner: this laptop, or a browser past the passcode gate${GATE.length < 32 ? " (TRISHAR_GATE_TOKEN is too short, so only this laptop)" : ""}; ERIX returns to ${PUBLIC_URL ? `${PUBLIC_URL}/erix/callback` : "this laptop only (TRISHAR_PUBLIC_URL not set)"}`);
  console.log(`voice: ${voiceOn ? `on (${voice.model} ${voice.speaker})` : "off, SARVAM_API_KEY missing"}`);
  if (voiceOn) console.log(`voice backups: ${BACKUPS.map((b) => b.name).join(", ") || "none (CARTESIA_API_KEY and ELEVENLABS_API_KEY are not set)"}`);
  if (!voiceValid) console.error("TTS_VOICE is not like bulbul:v4-flash/kavitha_te_conversation; using the default");
  console.log(`understanding: ${claudeOn ? "Claude, with quick rules for clear phrases" : "quick rules, ANTHROPIC_API_KEY missing"}`);
  void warmUp();
});

// Ready means the first turn is as quick as the rest: the voices list is loaded, the filler
// sounds are made, one call to Sarvam has answered (DNS, TLS and its warm path), and one call
// to Claude has compiled the intent schema (the first call after a while takes ~3 s).
// A failed warm-up is logged and the app still opens: voice or Claude may then be slow, which
// beats a page stuck on "Getting ready".
async function warmUp() {
  const t0 = Date.now();
  const calls: Promise<unknown>[] = [];
  if (voiceOn && !limits.capped()) {
    if (claudeOn) for (const lang of ["te", "en"] as const) FILLERS[lang].forEach((t, i) => calls.push(cachedTts(fillerFile(lang, i), t, lang, voice)));
    calls.push(
      synthesize("నమస్తే", "te").then(async ({ res, stop }) => {
        await res.arrayBuffer();
        stop();
      }),
    );
    limits.spend(cost.tts(6, voice.model));
  }
  if (claudeOn && !limits.capped()) {
    calls.push(
      askClaude("Hello", new Date(), false).then((u) => {
        if (u.tokens) limits.spend(cost.claude(u.tokens.input, u.tokens.output));
        if (u.via !== "claude") throw new Error("claude");
      }),
    );
  }
  const failed = (await Promise.allSettled(calls)).filter((r) => r.status === "rejected").length;
  if (failed) console.error(`warm-up: ${failed} of ${calls.length} calls failed`);
  ready = true;
  console.log(`ready in ${Date.now() - t0} ms${manifest ? "" : " (no /voices list)"}`);
}
