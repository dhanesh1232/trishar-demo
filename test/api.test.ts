// The server against a fake Sarvam and Claude: every failure the owner could meet on stage.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { after, before, test } from "node:test";
import { KEYS, startApp } from "./app.ts";
import { startFake, type Fake } from "./fake-upstream.ts";

let fake: Fake;
let app: Awaited<ReturnType<typeof startApp>>;
const sid = () => randomBytes(16).toString("hex");

const say = (url: string, session: string, text: string) =>
  fetch(`${url}/api/turn`, { method: "POST", headers: { "x-session": session, "content-type": "application/json" }, body: JSON.stringify({ text }) });
function speak(url: string, session: string, words: string, type = "audio/webm", wake = false) {
  const form = new FormData();
  form.append("audio", new Blob([`say:${words}`], { type }), "turn");
  if (wake) form.append("wake", "1");
  return fetch(`${url}/api/turn`, { method: "POST", headers: { "x-session": session }, body: form });
}
// The reply of a turn, whether plain JSON or streamed (the last NDJSON line).
const final = async (res: Response) => JSON.parse((await res.text()).trim().split("\n").at(-1)!);
const timed = async <T>(p: Promise<T>) => {
  const t0 = performance.now();
  const value = await p;
  return { value, ms: performance.now() - t0 };
};

before(async () => {
  fake = await startFake();
  app = await startApp(fake.url);
  // The server makes its 6 filler sounds at start; let that finish before counting TTS calls.
  for (let i = 0; i < 30 && fake.calls.tts < 6; i++) await new Promise((r) => setTimeout(r, 100));
});
after(async () => {
  await app?.stop();
  await fake?.close();
});
const reset = () => Object.assign(fake.mode, { stt: "ok", tts: "ok", claude: "ok" });

test("voice turn: heard text, reply, and audio that streams and answers byte ranges", async () => {
  reset();
  const ttsBefore = fake.calls.tts;
  const r = await (await speak(app.url, sid(), "Which customers have pending follow-ups?")).json();
  assert.equal(r.success, true);
  assert.equal(r.voiced, true);
  assert.equal(r.heard, "Which customers have pending follow-ups?");
  assert.match(r.display, /Ramesh/);
  assert.equal(r.via, "rules", "a clear phrase skips Claude");
  const audio = await fetch(`${app.url}/api/speech/${r.speechId}`);
  assert.equal(audio.status, 200);
  assert.equal(audio.headers.get("content-type"), "audio/mpeg");
  assert.equal((await audio.arrayBuffer()).byteLength, 4 * 4096);
  const probe = await fetch(`${app.url}/api/speech/${r.speechId}`, { headers: { range: "bytes=0-1" } });
  assert.equal(probe.status, 206);
  assert.equal(probe.headers.get("content-range"), `bytes 0-1/${4 * 4096}`);
  assert.equal(fake.calls.tts, ttsBefore + 1, "replays reuse the clip; Sarvam is paid once");
});

test("hands-free: talk in the shop never reaches the brain; with the wake word, only the request does", async () => {
  reset();
  const s = sid();
  const claude = fake.calls.claude;
  const heard = async (words: string) => (await speak(app.url, s, words, "audio/webm", true)).json();
  assert.deepEqual(await heard("Ravi, pass me that sugar packet please"), { success: true, ignored: true });
  assert.deepEqual(await heard("Trishala will come in the evening"), { success: true, ignored: true });
  assert.equal(fake.calls.claude, claude, "the room's talk is not sent to Claude");
  assert.deepEqual(await heard("Trishar"), { success: true, woke: true }, "only the name: the page listens for the request");
  const r = await final(await speak(app.url, s, "Hey Trishar, which customers have pending follow-ups?", "audio/webm", true));
  assert.equal(r.heard, "which customers have pending follow-ups?");
  assert.match(r.display, /Ramesh/);
  const tapped = await (await speak(app.url, s, "Which customers have pending follow-ups?")).json();
  assert.match(tapped.display, /Ramesh/, "a tap on the mic needs no wake word");
});

test("keys never reach the browser: page, scripts and every API response", async () => {
  reset();
  const s = sid();
  const bodies = await Promise.all(["/", "/voices.html", "/api/status", "/api/reminders"].map((p) => fetch(app.url + p).then((r) => r.text())));
  const t = await (await say(app.url, s, "set a reminder for them")).text();
  const v = await (await speak(app.url, s, "Which customers have pending follow-ups?")).json();
  const a = Buffer.from(await (await fetch(`${app.url}/api/speech/${v.speechId}`)).arrayBuffer()).toString("latin1");
  for (const text of [...bodies, t, JSON.stringify(v), a]) {
    assert.ok(!text.includes(KEYS.sarvam) && !text.includes(KEYS.anthropic));
  }
});

test("speech-to-text failing, hanging or hearing nothing: clear message, no hang", async () => {
  fake.mode.stt = "500";
  let r = await speak(app.url, sid(), "hello");
  assert.equal(r.status, 502);
  assert.equal((await r.json()).code, "STT_FAILED");

  fake.mode.stt = "hang";
  const hung = await timed(speak(app.url, sid(), "hello"));
  assert.equal(hung.value.status, 502);
  assert.equal((await hung.value.json()).code, "STT_TIMEOUT");
  assert.ok(hung.ms < 10_000, `took ${hung.ms} ms`);

  fake.mode.stt = "empty";
  r = await speak(app.url, sid(), "");
  assert.equal(r.status, 422);
  assert.equal((await r.json()).code, "NO_SPEECH");
  reset();
});

test("Claude failing or slow: the quick rules answer, tried once more, logged and never shown", async () => {
  fake.mode.claude = "500";
  const before = fake.calls.claude;
  let r = await final(await say(app.url, sid(), "set a reminder for them"));
  assert.equal(r.success, true);
  assert.equal(r.via, "rules");
  assert.equal(r.notice, null, "nothing about Claude reaches the owner");
  assert.equal(fake.calls.claude, before + 2, "one retry");
  assert.match(app.logs(), /claude: HTTP 500/);

  fake.mode.claude = "hang";
  const t0 = performance.now();
  r = await final(await say(app.url, sid(), "set a reminder for them"));
  const ms = performance.now() - t0;
  assert.equal(r.success, true);
  assert.equal(r.notice, null);
  assert.ok(ms > 7900 && ms < 11_000, `two 4 s tries, took ${ms} ms`);
  assert.match(app.logs(), /claude: timed out/);
  reset();

  r = await final(await say(app.url, sid(), "set a reminder for them"));
  assert.equal(r.via, "claude", "an unclear phrase goes to Claude when it is up");
});

test("a phrase for Claude gets a first line at once with a filler sound; a keyword phrase never does", async () => {
  reset();
  fake.mode.claude = "hang"; // Claude answers only after the 4.5 s timeout
  const t0 = performance.now();
  const res = await say(app.url, sid(), "set a reminder for them");
  assert.match(res.headers.get("content-type") ?? "", /ndjson/);
  const reader = res.body!.getReader();
  const first = JSON.parse(new TextDecoder().decode((await reader.read()).value).split("\n")[0]);
  const firstMs = performance.now() - t0;
  assert.equal(first.thinking, true);
  assert.match(first.filler, /^\/api\/filler\/en\/[0-2]$/);
  assert.ok(firstMs < 500, `first line after ${firstMs} ms`);
  for (let r = await reader.read(); !r.done; r = await reader.read()); // the reply line, after the timeout
  await new Promise((r) => setTimeout(r, 300)); // the reply's own audio reaches the fake TTS first

  const ttsBefore = fake.calls.tts;
  const sound = await fetch(app.url + first.filler);
  assert.equal(sound.status, 200);
  assert.equal(sound.headers.get("content-type"), "audio/mpeg");
  assert.equal(fake.calls.tts, ttsBefore, "fillers are made at start and served from disk");
  assert.equal((await fetch(`${app.url}/api/filler/te/9`)).status, 404);
  assert.equal((await fetch(`${app.url}/api/filler/__proto__/0`)).status, 404);

  const keyword = await say(app.url, sid(), "which customers have pending follow-ups");
  assert.match(keyword.headers.get("content-type") ?? "", /application\/json/);
  assert.equal((await keyword.json()).via, "rules");
  reset();
});

test("without ERIX, the pending list says it is sample customers, and to connect ERIX for real leads", async () => {
  reset();
  const en = await (await say(app.url, sid(), "which customers have pending follow-ups")).json();
  assert.match(en.display, /Ramesh[\s\S]*These are sample customers\. Connect ERIX to see your own leads\.$/);
  const te = await (await say(app.url, sid(), "Pending follow-ups evariki unnayi")).json();
  assert.match(te.display, /ఇవి sample customers\. మీ సొంత leads కోసం ERIX connect చేయండి\.$/);
  assert.equal((await (await fetch(`${app.url}/api/pending`)).json()).source, "demo", "the card is told the list is the demo's");
  const page = await (await fetch(`${app.url}/`)).text();
  assert.match(page, /id="psample" hidden>Sample customers\. Connect ERIX to see your own leads\./);
});

test("hosted site: past the passcode gate the owner gets every page and ERIX; without the cookie, nothing", async () => {
  const token = "ab12".repeat(12); // 48 hex characters, like deploy/setup.sh makes
  const hosted = await startApp(fake.url, { TRISHAR_GATE_TOKEN: token, TRISHAR_PUBLIC_URL: "https://trishar.ecodrix.com/" });
  // Through Caddy: a proxy header and the public host, never a laptop request.
  const proxied = (cookie = "") => ({ "x-forwarded-for": "203.0.113.9", host: "trishar.ecodrix.com", "x-session": sid(), ...(cookie ? { cookie } : {}) });
  const get = (path: string, cookie = "") => fetch(`${hosted.url}${path}`, { headers: proxied(cookie) });
  try {
    for (const cookie of ["", `trishar_gate=${"cd34".repeat(12)}`, `trishar_gate=${token.slice(0, 40)}`]) {
      for (const path of ["/api/reminders", "/api/sessions", "/apps", "/sessions"]) assert.equal((await get(path, cookie)).status, 403, `${path} with "${cookie}"`);
      assert.equal((await (await get("/api/connections/erix", cookie)).json()).available, false, "no ERIX card without the gate cookie");
    }
    const owner = `theme=dark; trishar_gate=${token}`;
    for (const path of ["/api/reminders", "/api/sessions", "/apps", "/sessions"]) assert.equal((await get(path, owner)).status, 200, `${path} for the owner`);
    assert.equal((await (await get("/api/connections/erix", owner)).json()).available, true);
    const connect = await (await fetch(`${hosted.url}/api/connections/erix/connect`, { method: "POST", headers: proxied(owner) })).json();
    assert.equal(new URL(connect.url).searchParams.get("redirect_uri"), "https://trishar.ecodrix.com/erix/callback", "ERIX returns to the hosted site");
    assert.doesNotMatch(hosted.logs(), new RegExp(token), "the gate token is never logged");
  } finally {
    await hosted.stop();
  }
});

test("text-to-speech failing or hanging: the text still arrives, audio fails fast, retry works", async () => {
  fake.mode.tts = "500";
  const r = await (await say(app.url, sid(), "which customers have pending follow-ups")).json();
  assert.equal(r.success, true);
  assert.match(r.display, /Ramesh/);
  let audio = await fetch(`${app.url}/api/speech/${r.speechId}`);
  assert.equal(audio.status, 502);
  assert.equal((await audio.json()).code, "TTS_FAILED");
  reset();
  audio = await fetch(`${app.url}/api/speech/${r.speechId}`);
  assert.equal(audio.status, 200, "the next request tries the clip again");

  fake.mode.tts = "hang";
  const r2 = await (await say(app.url, sid(), "which customers have pending follow-ups")).json();
  const hung = await timed(fetch(`${app.url}/api/speech/${r2.speechId}`));
  assert.equal(hung.value.status, 502);
  assert.ok(hung.ms < 7000, `took ${hung.ms} ms`);
  reset();
});

test("backup voices: Sarvam down, Cartesia speaks; Cartesia down too, ElevenLabs speaks; all down, the page is told", async () => {
  const keys = { CARTESIA_API_KEY: "test-cartesia-key-51d0", ELEVENLABS_API_KEY: "test-eleven-key-a3f2" };
  const backed = await startApp(fake.url, { ...keys, CARTESIA_BASE_URL: fake.url, ELEVENLABS_BASE_URL: fake.url });
  const speech = async () => {
    const r = await (await say(backed.url, sid(), "which customers have pending follow-ups")).json();
    return fetch(`${backed.url}/api/speech/${r.speechId}`);
  };
  try {
    assert.match(backed.logs(), /voice backups: cartesia, elevenlabs/);
    fake.backup.length = 0;
    fake.mode.tts = "500";
    let audio = await speech();
    assert.equal(audio.status, 200, "Cartesia spoke");
    assert.ok((await audio.arrayBuffer()).byteLength > 0);
    assert.equal(fake.backup.length, 1);
    const c = fake.backup[0];
    assert.equal(c.path, "/tts/bytes");
    assert.equal(c.headers.authorization, `Bearer ${keys.CARTESIA_API_KEY}`);
    assert.equal(c.headers["cartesia-version"], "2026-08-14");
    assert.deepEqual([c.body.model_id, c.body.language, (c.body.output_format as { container: string }).container], ["sonic-3.6", "en", "mp3"]);
    assert.match(String(c.body.transcript), /Ramesh/);

    fake.mode.cartesia = "500";
    audio = await speech();
    assert.equal(audio.status, 200, "ElevenLabs spoke");
    const e = fake.backup.at(-1)!;
    assert.match(e.path, /^\/v1\/text-to-speech\/[^/]+\/stream\?output_format=mp3_44100_128$/);
    assert.equal(e.headers["xi-api-key"], keys.ELEVENLABS_API_KEY);
    assert.deepEqual([e.body.model_id, e.body.language_code], ["eleven_v4_turbo", "en"]);

    fake.mode.eleven = "500";
    audio = await speech();
    assert.equal(audio.status, 502, "no voice at all: the page shows the text and says voice is not working");
    assert.equal((await audio.json()).code, "TTS_FAILED");
    assert.match(backed.logs(), /trying cartesia[\s\S]*trying elevenlabs/);
    assert.doesNotMatch(backed.logs(), /test-cartesia-key|test-eleven-key|Ramesh/, "no key and no reply text in the log");
  } finally {
    Object.assign(fake.mode, { cartesia: "ok", eleven: "ok" });
    reset();
    await backed.stop();
  }
});

test("Guard's table: a reminder is saved at once, checked, exactly once; a yes or no after it saves nothing", async () => {
  reset();
  const s = sid();
  const turn = async (text: string) => (await say(app.url, s, text)).json();
  assert.match((await turn("yes")).display, /[Nn]othing/);
  const done = await turn("Set reminder for them tomorrow at 10 am");
  assert.equal(done.saved, true);
  assert.equal(done.awaitingConfirm, false, "nothing waits for a yes");
  assert.match(done.display, /Ramesh.+tomorrow.+10:00 am.+Say undo/, "the reply names who and when, then how to undo (either wording)");
  for (const after of ["yes", "no"]) assert.equal((await turn(after)).saved, false, after);
  const { reminders } = await (await fetch(`${app.url}/api/reminders`)).json();
  assert.equal(reminders.length, 5);
});

test("side panel and cards: pending shows only a phone's last 4 digits; a saved reminder leaves no plan waiting", async () => {
  reset();
  const all = JSON.parse(readFileSync("data/customers.json", "utf8")) as { phone: string }[];
  const body = await (await fetch(`${app.url}/api/pending`)).text();
  const { pending } = JSON.parse(body);
  assert.equal(pending.length, 5);
  assert.deepEqual(pending.map((p: { due: string }) => p.due), [...pending.map((p: { due: string }) => p.due)].sort(), "soonest due first");
  assert.ok(pending.every((p: { phoneLast4: string }) => /^\d{4}$/.test(p.phoneLast4)));
  for (const { phone } of all) assert.ok(!body.includes(phone.slice(-10, -4)), "no more of a phone than its last 4 digits");

  // Its own time: the same people at the same time are never saved twice, and other tests saved 10 am.
  const done = await (await say(app.url, sid(), "Set reminder for them tomorrow at 9 am")).text();
  for (const { phone } of all) assert.ok(!done.includes(phone.slice(-10, -4)), "the saved reply carries no phone number");
  assert.equal(JSON.parse(done).plan, null);
  assert.equal(JSON.parse(done).savedCount, 5);
});

test("move by voice: the saved reminder gets its new time on disk, and undo puts the old time back", async () => {
  reset();
  const s = sid();
  const ravi = async () =>
    ((await (await fetch(`${app.url}/api/reminders`)).json()).reminders as { customerName: string; at: string }[]).filter((r) => r.customerName === "Ravi").map((r) => r.at);
  await final(await say(app.url, s, "Set reminder for Ravi tomorrow at 8 am"));
  const was = await ravi();
  assert.equal(was.length, 1);
  const moved = await final(await say(app.url, s, "Move Ravi's reminder for tomorrow to 6 pm"));
  assert.equal(moved.moved, 1);
  assert.match(moved.display, /^Moved the reminder for Ravi/);
  assert.notDeepEqual(await ravi(), was);
  const back = await final(await say(app.url, s, "undo"));
  assert.equal(back.undone, true);
  assert.deepEqual(await ravi(), was, "the old time is back on disk");
});

test("sessions: each keeps its own conversation, a reload gets it back, and the history page is laptop only", async () => {
  reset();
  const a = sid();
  const b = sid();
  await final(await say(app.url, a, "Which customers have pending follow-ups?"));
  await final(await say(app.url, a, "Set reminder for them tomorrow at 7 am"));
  await final(await say(app.url, b, "my number is 9000012345, show my reminders"));
  const history = async (key: string) => (await fetch(`${app.url}/api/history`, { headers: { "x-session": key } })).json();
  const mine = await history(a);
  assert.deepEqual(mine.turns.map((t: { said: string }) => t.said), ["Which customers have pending follow-ups?", "Set reminder for them tomorrow at 7 am"]);
  assert.deepEqual(mine.turns[1].did.map((d: { result: string }) => d.result), ["done"]);
  assert.ok(mine.turns.every((t: { ms: { answered: number } }) => t.ms.answered >= 0), "each turn keeps how long it took");
  assert.ok(!JSON.stringify(mine).includes(a), "the session key is never sent back");
  const theirs = await history(b);
  assert.equal(theirs.turns.length, 1, "another session's conversation is its own");
  assert.match(theirs.turns[0].said, /•••345/);
  assert.doesNotMatch(JSON.stringify(theirs), /9000012345/, "a phone number is kept masked");

  const { sessions } = await (await fetch(`${app.url}/api/sessions`)).json();
  assert.ok([mine.id, theirs.id].every((id: string) => sessions.some((s: { id: string }) => s.id === id)));
  const one = await (await fetch(`${app.url}/api/sessions/${mine.id}`)).json();
  assert.equal(one.turns.length, 2);
  assert.equal((await fetch(`${app.url}/api/sessions/0000000000000000`)).status, 404);
  assert.equal((await fetch(`${app.url}/api/sessions`, { headers: { "x-forwarded-for": "203.0.113.9" } })).status, 403, "laptop only");
  const page = await fetch(`${app.url}/sessions/${mine.id}`);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("x-robots-tag"), "noindex");
  assert.equal((await fetch(`${app.url}/api/history`)).status, 400, "no session key, no history");
  const apps = await fetch(`${app.url}/apps`);
  assert.equal(apps.status, 200);
  assert.match(await apps.text(), /Connected apps[\s\S]*ERIX[\s\S]*What Trishar did/, "the connected apps page, in English");
  assert.equal((await fetch(`${app.url}/apps`, { headers: { "x-forwarded-for": "203.0.113.9" } })).status, 403, "connected apps are laptop only");
  // Every page carries the same tabs: Talk, History, Voices, Connected apps.
  for (const path of ["/", "/sessions", "/voices.html", "/apps"]) {
    const html = await (await fetch(`${app.url}${path}`)).text();
    assert.match(html, /href="\/"[^>]*>Talk<[\s\S]*href="\/sessions"[^>]*>History<[\s\S]*href="\/voices"[^>]*>Voices<[\s\S]*href="\/apps"[^>]*>Connected apps</, `${path} has the tabs`);
  }
});

test("slow line: the mic opening warms the line to Sarvam, and a stuck voice start is tried once more", async () => {
  reset();
  assert.equal((await fetch(`${app.url}/api/warm`, { method: "POST" })).status, 400, "no session key");
  const warms = fake.warms;
  assert.equal((await fetch(`${app.url}/api/warm`, { method: "POST", headers: { "x-session": sid() } })).status, 200);
  for (let i = 0; i < 50 && fake.warms === warms; i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(fake.warms > warms, "a free HEAD went to Sarvam");

  fake.mode.tts = "hang-once"; // as on 13 Dec: the first voice start after a pause hung until the timeout
  const tts = fake.calls.tts;
  const r = await (await say(app.url, sid(), "which customers have pending follow-ups")).json();
  const audio = await timed(fetch(`${app.url}/api/speech/${r.speechId}`));
  assert.equal(audio.value.status, 200, "the voice still plays");
  assert.equal(fake.calls.tts - tts, 2, "tried once more");
  assert.ok(audio.ms < 4000, `took ${audio.ms} ms`);
  reset();
});

test("Claude down: the turn still answers from Trishar's rules, and for a minute Claude is not even tried", async () => {
  const down = await startApp(fake.url, { CLAUDE_DOWN_MS: "60000" });
  try {
    fake.mode.claude = "500";
    const s = sid();
    const long = "could you please tell me which of my customers still have pending follow-ups today"; // too long for the quick path
    const first = await final(await say(down.url, s, long));
    assert.equal(first.via, "rules");
    assert.match(first.display, /due today/i);
    const calls = fake.calls.claude;
    const second = await timed(say(down.url, s, long).then(final));
    assert.equal(fake.calls.claude, calls, "Claude is not tried again within the minute");
    assert.equal(second.value.via, "rules");
    assert.match(second.value.notice ?? "", /Claude isn't answering/);
    assert.ok(second.ms < 1500, `took ${second.ms} ms`);
  } finally {
    reset();
    await down.stop();
  }
});

test("double tap: a second turn for the same session while one is running is refused", async () => {
  reset();
  fake.mode.claude = "hang";
  const s = sid();
  const [a, b] = await Promise.all([say(app.url, s, "set a reminder for them"), new Promise((r) => setTimeout(r, 100)).then(() => say(app.url, s, "set a reminder for them"))]);
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  reset();
});

test("bad input is refused with a clear code", async () => {
  let r = await fetch(`${app.url}/api/turn`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"text":"hi"}' });
  assert.equal((await r.json()).code, "BAD_SESSION");
  r = await say(app.url, sid(), "");
  assert.equal((await r.json()).code, "BAD_TEXT");
  r = await speak(app.url, sid(), "hello", "video/x-msvideo");
  assert.equal((await r.json()).code, "BAD_AUDIO_TYPE");
  const form = new FormData();
  form.append("audio", new Blob([new Uint8Array(6 * 1024 * 1024)], { type: "audio/webm" }), "turn");
  r = await fetch(`${app.url}/api/turn`, { method: "POST", headers: { "x-session": sid() }, body: form });
  assert.equal(r.status, 413);
});

test("voices page samples: only listed voices and replies, made once then served from disk", async () => {
  reset();
  const url = `${app.url}/api/voice-sample?voice=${encodeURIComponent("bulbul:v3/anand")}&reply=list-te`;
  const before = fake.calls.tts;
  const first = await fetch(url);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("content-type"), "audio/mpeg");
  assert.equal((await fetch(url)).status, 200);
  assert.equal(fake.calls.tts, before + 1, "second play comes from disk");
  assert.equal((await fetch(url, { headers: { range: "bytes=0-1" } })).status, 206);
  for (const lang of ["hi", "ta", "ml", "kn"]) {
    const sample = await fetch(`${app.url}/api/voice-sample?voice=${encodeURIComponent("bulbul:v4-flash/kavitha_te_conversation")}&reply=list-${lang}`);
    assert.equal(sample.status, 200, `${lang} sample plays`);
    assert.equal(fake.languages.at(-1), `${lang}-IN`, `${lang} sample is made in ${lang}-IN`);
  }
  assert.equal((await fetch(`${app.url}/api/voice-sample?voice=bulbul:v3/nobody&reply=list-te`)).status, 404);
  assert.equal((await fetch(`${app.url}/api/voice-sample?voice=${encodeURIComponent("bulbul:v3/anand")}&reply=anything`)).status, 404);
});

test("logs hold no customer names, no transcripts and no keys", () => {
  const logs = app.logs();
  const customers = JSON.parse(readFileSync("data/customers.json", "utf8")) as { name: string; name_te: string }[];
  for (const c of customers) assert.ok(!logs.includes(c.name) && !logs.includes(c.name_te), `log mentions ${c.name}`);
  for (const s of ["pending follow-ups", "reminder for them", KEYS.sarvam, KEYS.anthropic]) assert.ok(!logs.includes(s), `log has "${s}"`);
  assert.match(logs, /stt: timed out/, "errors are logged as codes");
});

test("not ready until warm-up is done: health 503 and turns refused, then both open", async () => {
  fake.mode.tts = "hang"; // warm-up waits out the 5 s TTS timeout
  const calls = fake.calls.tts;
  const slow = await startApp(fake.url, {}, false);
  while (fake.calls.tts < calls + 7) await new Promise((r) => setTimeout(r, 20)); // all 7 warm-up calls are hanging
  reset(); // later calls answer; the hung ones still time out
  try {
    const health = await fetch(`${slow.url}/api/health`);
    assert.equal(health.status, 503);
    assert.equal((await (await fetch(`${slow.url}/api/status`)).json()).ready, false);
    const early = await say(slow.url, sid(), "yes");
    assert.equal(early.status, 503);
    assert.equal((await early.json()).code, "NOT_READY");
    let ms = 0;
    while (!(await fetch(`${slow.url}/api/health`)).ok && ms < 10_000) (await new Promise((r) => setTimeout(r, 200)), (ms += 200));
    assert.ok(ms < 10_000, "never became ready");
    assert.equal((await say(slow.url, sid(), "yes")).status, 200);
    assert.match(slow.logs(), /warm-up: 7 of 8 calls failed/); // all voice calls; Claude answered
  } finally {
    await slow.stop();
  }
});

test("reset demo: reminders cleared, a pending undo forgotten, session header needed, npm run reset works", async () => {
  reset();
  const s = sid();
  const reminders = async () => (await (await fetch(`${app.url}/api/reminders`)).json()).reminders.length;
  await say(app.url, s, "Set reminder for them tomorrow at 10 am"); // saved at once; undo would take it back

  assert.ok((await reminders()) > 0);
  assert.equal((await fetch(`${app.url}/api/reset`, { method: "POST" })).status, 400, "no session header, no reset");
  assert.equal((await fetch(`${app.url}/api/reset`, { method: "POST", headers: { "x-session": sid() } })).status, 200);
  assert.equal(await reminders(), 0);
  const undo = await (await say(app.url, s, "undo")).json();
  assert.match(undo.display, /[Nn]othing/, "the undo from before the reset is gone");
  assert.equal(undo.undone, false);
  assert.equal((await (await fetch(`${app.url}/api/pending`)).json()).pending.length, 5, "seed customers intact");

  await say(app.url, s, "Set reminder for them tomorrow at 10 am");
  assert.match(execFileSync(process.execPath, ["scripts/reset.ts", app.url]).toString(), /Demo reset/);
  assert.equal(await reminders(), 0);
});

// A phone on the same Wi-Fi opens the laptop's Wi-Fi address. fetch always sends the URL's own
// Host, so node:http stands in for the phone.
const fromPhone = (url: string, session: string, method: string, path: string, body?: string) =>
  new Promise<{ status: number; text: string }>((resolve, reject) => {
    const port = new URL(url).port;
    const headers = { host: `192.168.1.20:${port}`, "x-session": session, ...(body ? { "content-type": "application/json" } : {}) };
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let text = "";
      res.on("data", (d) => (text += d)).on("end", () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on("error", reject).end(body);
  });

test("saved reminders and reset are laptop only: a phone on the same Wi-Fi talks and saves, never reads or deletes", async () => {
  reset();
  const phone = sid();
  const count = async () => (await (await fetch(`${app.url}/api/reminders`)).json()).reminders.length;
  const before = await count();
  assert.equal((await fromPhone(app.url, phone, "GET", "/")).status, 200, "the main page opens on the phone");
  assert.equal((await fromPhone(app.url, phone, "GET", "/api/pending")).status, 200, "pending follow-ups show on the phone");
  const turn = (text: string) => fromPhone(app.url, phone, "POST", "/api/turn", JSON.stringify({ text }));
  assert.equal((await turn("Set reminder for them tomorrow at 10 am")).status, 200);
  assert.equal((await turn("yes")).status, 200);
  const saved = await count();
  assert.ok(saved > before, "the phone still saves reminders by voice");
  for (const [method, path] of [["GET", "/api/reminders"], ["POST", "/api/reset"]]) {
    const r = await fromPhone(app.url, phone, method, path);
    assert.equal(r.status, 403, path);
    assert.equal(JSON.parse(r.text).code, "LOCAL_ONLY", path);
  }
  const tunnel = await fetch(`${app.url}/api/reset`, { method: "POST", headers: { "x-session": sid(), "cf-connecting-ip": "203.0.113.9" } });
  assert.equal(tunnel.status, 403, "a visitor through a tunnel cannot delete either");
  assert.equal(await count(), saved, "nothing was deleted");
});

test("undo by voice: the last save is taken off the disk, the page is told, and a second undo removes nothing", async () => {
  reset();
  const s = sid();
  const count = async () => (await (await fetch(`${app.url}/api/reminders`)).json()).reminders.length;
  await say(app.url, s, "Set reminder for them tomorrow at 10 am");
  const before = await count();
  // A second save at another time: the same time again is not saved twice.
  const done = await final(await say(app.url, s, "Set reminder for them tomorrow at 11 am"));
  assert.match(done.display, /undo/i, "the owner is told how to take it back");
  assert.ok((await count()) > before);
  const undone = await final(await say(app.url, s, "undo"));
  assert.equal(undone.undone, true);
  assert.match(undone.display, /taken back/i);
  assert.equal(await count(), before, "only the last save is gone");
  const again = await final(await say(app.url, s, "undo"));
  assert.equal(again.undone, false);
  assert.equal(await count(), before);

  // The owner's record shows both: done at once (no yes asked), then undone.
  const { entries } = await (await fetch(`${app.url}/api/activity`)).json();
  const [last, saved] = entries.filter((e: { tool: string }) => e.tool === "reminder");
  assert.deepEqual([last.result, last.auto], ["undone", undefined]);
  assert.deepEqual([saved.result, saved.auto, saved.answer], ["done", true, undefined]);
  assert.match(last.who, /Ramesh/);
});

test("a turn still running during a reset does not bring back its old undo", async () => {
  reset();
  const s = sid();
  await say(app.url, s, "Set reminder for them tomorrow at 10 am"); // saved; the session now holds its undo
  fake.mode.claude = "hang";
  const inFlight = say(app.url, s, "set a reminder for them").then(final); // goes to Claude, ~9 s
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await fetch(`${app.url}/api/reset`, { method: "POST", headers: { "x-session": sid() } })).status, 200);
  const r = await inFlight;
  assert.equal(r.code, "RESET");
  reset();
  assert.match((await (await say(app.url, s, "undo")).json()).display, /[Nn]othing/, "the old undo stayed gone");
  assert.equal((await (await fetch(`${app.url}/api/reminders`)).json()).reminders.length, 0);
});

test("rate limit per visitor: the next turn past the limit gets 429", async () => {
  const limited = await startApp(fake.url, { TURNS_PER_MINUTE: "3" });
  try {
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await say(limited.url, sid(), "yes")).status);
    assert.deepEqual(statuses, [200, 200, 200, 429]);
  } finally {
    await limited.stop();
  }
});

test("daily spend cap: past it the app keeps working in text-only demo mode", async () => {
  reset();
  // Above the six filler sounds made at start (about ₹0.13), below that plus one voice turn.
  const capped = await startApp(fake.url, { DAILY_SPEND_CAP_INR: "0.2" });
  try {
    const first = await (await speak(capped.url, sid(), "Which customers have pending follow-ups?")).json();
    assert.equal(first.success, true);
    const status = await (await fetch(`${capped.url}/api/status`)).json();
    assert.equal(status.capped, true);
    assert.equal(status.voice, false);
    const text = await (await say(capped.url, sid(), "which customers have pending follow-ups")).json();
    assert.equal(text.success, true);
    assert.equal(text.speechId, null);
    assert.match(text.notice, /spend limit/);
    const voice = await speak(capped.url, sid(), "hello");
    assert.equal((await voice.json()).code, "CAPPED");
  } finally {
    await capped.stop();
  }
});

test("monthly spend cap: past it, text-only until the 1st; spend is kept in whole paise and an old file carries over", async () => {
  const month = await startApp(fake.url, { DAILY_SPEND_CAP_INR: "200", MONTHLY_SPEND_CAP_INR: "0.2" });
  try {
    await speak(month.url, sid(), "Which customers have pending follow-ups?");
    const status = await (await fetch(`${month.url}/api/status`)).json();
    assert.deepEqual([status.capped, status.cap, status.voice], [true, "month", false]);
    assert.match((await (await say(month.url, sid(), "which customers have pending follow-ups")).json()).notice, /This month's spend limit is reached.*until the 1st/);
  } finally {
    await month.stop();
  }
  const { Limits } = await import("../src/app/limits.ts");
  const dir = mkdtempSync(join(tmpdir(), "spend-"));
  const file = join(dir, "spend.json");
  const now = Date.parse("2026-12-13T08:00:00Z");
  writeFileSync(file, JSON.stringify({ day: "2026-12-13", inr: 31.041035 })); // the file from before the monthly cap
  const l = new Limits({ perMinute: 10, perDay: 200, capInr: 200, monthCapInr: 3000, file });
  assert.deepEqual(l.spentPaise(now), { day: 3105, month: 3105 }, "rupees carried over as whole paise, rounded up");
  l.spend(0.144, now); // one speech-to-text call
  assert.deepEqual(l.spentPaise(now), { day: 3120, month: 3120 });
  assert.deepEqual(l.spentPaise(Date.parse("2026-12-14T08:00:00Z")), { day: 0, month: 3120 }, "a new day starts at 0; the month keeps counting");
  assert.deepEqual(l.spentPaise(Date.parse("2027-01-01T08:00:00Z")), { day: 0, month: 0 });
  assert.ok(Number.isInteger(JSON.parse(readFileSync(file, "utf8")).monthPaise));
});
