import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { claudeOn, understand } from "./brain.ts";
import { respond, type Customer, type Reminder, type Session } from "./flow.ts";
import { speak, transcribe, voiceOn } from "./sarvam.ts";

const PORT = 3000;
const STORE = "store/reminders.json";
const MAX_AUDIO = 5 * 1024 * 1024;
const AUDIO_TYPES = new Set(["audio/webm", "audio/ogg", "audio/mp4", "audio/wav", "audio/x-wav", "audio/mpeg"]);
const TextBody = z.object({ text: z.string().trim().min(1).max(300) });

const customers: Customer[] = JSON.parse(readFileSync("data/customers.json", "utf8"));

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
  mkdirSync("store", { recursive: true });
  writeFileSync(`${STORE}.tmp`, JSON.stringify([...loadReminders(), ...add], null, 2));
  renameSync(`${STORE}.tmp`, STORE);
}

// shortcut: sessions live in memory (lost on restart, one process only), fine for a demo; move to Postgres for real use.
const sessions = new Map<string, Session>();
function remember(id: string, s: Session): void {
  sessions.delete(id);
  sessions.set(id, s);
  if (sessions.size > 500) sessions.delete(sessions.keys().next().value!);
}

const fail = (c: Context, status: 400 | 413 | 415 | 422 | 500 | 502, error: string, code: string) =>
  c.json({ success: false, error, code }, status);
const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));

const app = new Hono();

// Which keys are set, as booleans only, so the page can say what is missing.
app.get("/api/status", (c) => c.json({ success: true, voice: voiceOn, claude: claudeOn }));

// Saved reminders, oldest first.
app.get("/api/reminders", (c) => {
  try {
    return c.json({ success: true, reminders: loadReminders() });
  } catch (err) {
    console.error(`reminders: ${reason(err)}`);
    return fail(c, 500, "Could not read saved reminders.", "STORE_READ_FAILED");
  }
});

// One turn: typed text (JSON) or a voice clip (multipart "audio") in, reply text and voice out.
app.post(
  "/api/turn",
  bodyLimit({ maxSize: MAX_AUDIO + 64 * 1024, onError: (c) => fail(c, 413, "Recording is too long. Keep it under 15 seconds.", "TOO_LARGE") }),
  async (c) => {
    const sid = c.req.header("x-session") ?? "";
    if (!/^[0-9a-f]{32}$/.test(sid)) return fail(c, 400, "Missing or bad session id. Reload the page.", "BAD_SESSION");

    let text: string;
    if ((c.req.header("content-type") ?? "").startsWith("multipart/form-data")) {
      if (!voiceOn) return fail(c, 400, "Voice is off because SARVAM_API_KEY is missing. Please type instead.", "VOICE_OFF");
      const audio = (await c.req.parseBody()).audio;
      if (!(audio instanceof File) || audio.size === 0) return fail(c, 400, "No recording received. Please try again.", "BAD_AUDIO");
      const type = audio.type.split(";")[0];
      if (!AUDIO_TYPES.has(type)) return fail(c, 415, "This browser's recording format is not supported. Please type instead.", "BAD_AUDIO_TYPE");
      try {
        text = await transcribe(new Blob([await audio.arrayBuffer()], { type }));
      } catch (err) {
        console.error(`stt: ${reason(err)}`);
        return fail(c, 502, `Speech-to-text failed (${reason(err)}). Please try again or type.`, "STT_FAILED");
      }
      if (!text) return fail(c, 422, "I could not hear any words. Please speak again.", "NO_SPEECH");
    } else {
      const parsed = TextBody.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return fail(c, 400, "Please send a message of 1 to 300 characters.", "BAD_TEXT");
      text = parsed.data.text;
    }

    const now = new Date();
    const s = sessions.get(sid) ?? {};
    const { intent, notice } = await understand(text, now, Boolean(s.proposal));
    let reply: string;
    let saved = false;
    try {
      reply = respond(intent, s, now, customers, (r) => {
        saveReminders(r);
        saved = true;
      });
    } catch (err) {
      console.error(`save: ${reason(err)}`);
      return fail(c, 500, "Could not save the reminders, so nothing was saved. Please say yes again.", "SAVE_FAILED");
    }
    remember(sid, s);

    let audio: string | null = null;
    const notices = notice ? [notice] : [];
    if (voiceOn) {
      try {
        audio = await speak(reply, intent.lang);
      } catch (err) {
        console.error(`tts: ${reason(err)}`);
        notices.push(`Voice reply failed (${reason(err)}).`);
      }
    }
    return c.json({
      success: true,
      heard: text,
      reply,
      lang: intent.lang,
      audio,
      awaitingConfirm: Boolean(s.proposal),
      saved,
      notice: notices.join(" ") || null,
    });
  },
);

app.use("/*", serveStatic({ root: "./public" }));

serve({ fetch: app.fetch, port: PORT }, () => {
  console.log(`Trishar on http://localhost:${PORT}`);
  console.log(`voice: ${voiceOn ? "on (Sarvam)" : "off, SARVAM_API_KEY missing"}`);
  console.log(`understanding: ${claudeOn ? "Claude" : "demo rules, ANTHROPIC_API_KEY missing"}`);
});
