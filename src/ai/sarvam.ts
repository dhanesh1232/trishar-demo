// Sarvam speech: Saaras for speech-to-text, Bulbul for text-to-speech, with Cartesia and
// ElevenLabs as backup voices (see BACKUPS). The key comes only
// from the environment. Every call has a timeout, and errors carry a short code, never
// Sarvam's text, so nothing the owner said can reach the logs.
import { randomUUID } from "node:crypto";
import type { Lang } from "../core/flow.ts";

const BASE = process.env.SARVAM_BASE_URL ?? "https://api.sarvam.ai"; // tests point this at a fake
const key = process.env.SARVAM_API_KEY;
export const voiceOn = Boolean(key);

// Chosen by scripts/hearing.ts (eval/hearing.md, 28 Nov 2026): auto-detect with plain
// transcription got 60 of 60 clean and noisy clips; both codemix settings misheard a noisy
// "No, don't save it" as "... save it". English words come back in Telugu script (రిమైండర్).
export const STT = { model: "saaras:v4", mode: "transcribe", language_code: "unknown" };
const STT_TIMEOUT_MS = 8000;

// Settings from Sarvam's TTS best-practice guide (Nov 2026): pace 1.0 for conversation, the
// highest rate streaming allows, MP3 so the browser plays it while it arrives. Numbers, times
// and dates are sent as digits for Sarvam to read (enable_preprocessing), as its guide advises.
export const TTS = { pace: 1.0, speech_sample_rate: 24000, output_audio_codec: "mp3", enable_preprocessing: true };
const TTS_FIRST_BYTE_MS = 2500; // a healthy first sound came in 0.1 to 0.5 s; slower is a stalled connection, tried once more
const TTS_TOTAL_MS = 30_000;

export type Voice = { model: string; speaker: string };
export const DEFAULT_VOICE = "bulbul:v4-flash/kavitha_te_conversation";
export function parseVoice(value: string): Voice | null {
  const m = /^(bulbul:[a-z0-9.-]+)\/([a-z0-9_]+)$/.exec(value.trim());
  return m ? { model: m[1], speaker: m[2] } : null;
}
// TTS_VOICE is set after picking one by ear on /voices.
export const voice: Voice = parseVoice(process.env.TTS_VOICE || DEFAULT_VOICE) ?? parseVoice(DEFAULT_VOICE)!;
export const voiceValid = !process.env.TTS_VOICE || parseVoice(process.env.TTS_VOICE) !== null;

export class SpeechError extends Error {}

// New connections from the demo laptop often stall 1 to 3 s before connecting (measured 13 Dec 2026 for
// Sarvam, Google and Anthropic alike), and an idle connection closes after a few seconds. A free HEAD
// every 3 s, for 2 minutes after the mic was last used, keeps one connection open for speech to text and
// the voice. No key is sent.
// shortcut: a timer per process; upgrade to a pooled agent with a long keep-alive if the server ever runs on a real host.
let warmUntil = 0;
let warmTimer: ReturnType<typeof setInterval> | null = null;
export function warmLine(): void {
  warmUntil = Date.now() + 120_000;
  if (warmTimer) return;
  const ping = () => {
    if (Date.now() > warmUntil && warmTimer) {
      clearInterval(warmTimer);
      warmTimer = null;
      return;
    }
    fetch(BASE + "/", { method: "HEAD", signal: AbortSignal.timeout(5000) }).then(
      (r) => r.body?.cancel(),
      () => {}, // a failed warm-up changes nothing: the real request connects by itself
    );
  };
  ping();
  warmTimer = setInterval(ping, 3000);
  warmTimer.unref();
}

const post = (path: string, body: FormData | string, firstByteMs: number, totalMs: number) =>
  send(BASE + path, { "api-subscription-key": key ?? "" }, body, firstByteMs, totalMs);

async function send(url: string, headers: Record<string, string>, body: FormData | string, firstByteMs: number, totalMs: number) {
  if (typeof body === "string") headers = { ...headers, "content-type": "application/json" };
  const ctl = new AbortController();
  const first = setTimeout(() => ctl.abort(), firstByteMs);
  const total = setTimeout(() => ctl.abort(), totalMs);
  const stop = () => (clearTimeout(first), clearTimeout(total));
  try {
    const res = await fetch(url, { method: "POST", headers, body, signal: ctl.signal });
    clearTimeout(first);
    if (!res.ok) {
      await res.body?.cancel();
      throw new SpeechError(`HTTP ${res.status}`);
    }
    return { res, stop };
  } catch (err) {
    stop();
    if (err instanceof SpeechError) throw err;
    throw new SpeechError(ctl.signal.aborted ? "timed out" : "unreachable");
  }
}

export async function transcribe(audio: Blob, stt: Partial<typeof STT> = {}): Promise<{ text: string; language: string | null }> {
  const form = new FormData();
  form.append("file", audio, "turn");
  for (const [k, v] of Object.entries({ ...STT, ...stt })) form.append(k, v);
  const { res, stop } = await post("/speech-to-text", form, STT_TIMEOUT_MS, STT_TIMEOUT_MS);
  try {
    const data = await res.json();
    return { text: String(data.transcript ?? "").trim(), language: data.language_code ?? null };
  } catch {
    throw new SpeechError("bad reply");
  } finally {
    stop();
  }
}

/** Opens a TTS stream: MP3 bytes as Sarvam makes them. */
export async function synthesize(text: string, lang: Lang, v: Voice = voice, extra: Record<string, unknown> = {}) {
  const body = JSON.stringify({ text, language_code: lang === "te" ? "te-IN" : "en-IN", model: v.model, speaker: v.speaker, ...TTS, ...extra });
  return post("/text-to-speech/stream", body, TTS_FIRST_BYTE_MS, TTS_TOTAL_MS);
}

// Backup voices, tried in this order when Sarvam's voice does not start. Both speak Telugu and
// English and send MP3 (vendor docs, 13 Dec 2026: Cartesia /tts/bytes with sonic-3.6, ElevenLabs
// /stream with eleven_v4_turbo). Each is on only when its key is set. The voice IDs default to
// the vendors' example voices; pick one by ear and set CARTESIA_VOICE_ID or ELEVENLABS_VOICE_ID.
const BACKUP_FIRST_BYTE_MS = 5000; // a new connection to a new host: more room than Sarvam's warm line
const cartesia = { key: process.env.CARTESIA_API_KEY, base: process.env.CARTESIA_BASE_URL ?? "https://api.cartesia.ai", voice: process.env.CARTESIA_VOICE_ID || "db6b0ed5-d5d3-463d-ae85-518a07d3c2b4" };
const eleven = { key: process.env.ELEVENLABS_API_KEY, base: process.env.ELEVENLABS_BASE_URL ?? "https://api.elevenlabs.io", voice: process.env.ELEVENLABS_VOICE_ID || "JBFqnCBsd6RMkjVDRZzb" };
type Opened = Awaited<ReturnType<typeof synthesize>>;
export const BACKUPS: { name: string; open: (text: string, lang: Lang) => Promise<Opened> }[] = [
  ...(cartesia.key
    ? [{
        name: "cartesia",
        open: (text: string, lang: Lang) =>
          send(
            `${cartesia.base}/tts/bytes`,
            { authorization: `Bearer ${cartesia.key}`, "cartesia-version": "2026-08-14" },
            JSON.stringify({ model_id: "sonic-3.6", transcript: text, voice: { id: cartesia.voice }, language: lang, output_format: { container: "mp3", sample_rate: 24000, bit_rate: 128000 } }),
            BACKUP_FIRST_BYTE_MS,
            TTS_TOTAL_MS,
          ),
      }]
    : []),
  ...(eleven.key
    ? [{
        name: "elevenlabs",
        open: (text: string, lang: Lang) =>
          send(
            `${eleven.base}/v1/text-to-speech/${encodeURIComponent(eleven.voice)}/stream?output_format=mp3_44100_128`,
            { "xi-api-key": eleven.key! },
            JSON.stringify({ text, model_id: "eleven_v4_turbo", language_code: lang }),
            BACKUP_FIRST_BYTE_MS,
            TTS_TOTAL_MS,
          ),
      }]
    : []),
];

/** Opens the voice: Sarvam, once more on a stalled start, then each backup. Says which one answered. */
async function openVoice(text: string, lang: Lang): Promise<Opened & { by: string }> {
  let err: unknown;
  try {
    // A voice start stuck on a stalled connection is tried once more, on a new one.
    const opened = await synthesize(text, lang).catch((e) => {
      if (!(e instanceof SpeechError && e.message === "timed out")) throw e;
      console.error("tts: timed out, trying once more");
      return synthesize(text, lang);
    });
    return { ...opened, by: "sarvam" };
  } catch (e) {
    err = e;
  }
  for (const b of BACKUPS) {
    if (!(err instanceof SpeechError)) break;
    console.error(`tts: ${err.message}, trying ${b.name}`);
    try {
      return { ...(await b.open(text, lang)), by: b.name };
    } catch (e) {
      err = e;
    }
  }
  throw err;
}

// A reply's audio, kept while it plays: the browser may ask for it again (Safari asks for byte
// ranges, a replay button asks for all of it) and Sarvam is paid once.
// shortcut: clips live in memory for 5 minutes on one process, fine for a demo server.
export type Clip = { text: string; lang: Lang; chunks: Buffer[]; done: boolean; error: string | null; wake: (() => void)[]; at: number };
const clips = new Map<string, Clip>();
const CLIP_TTL_MS = 5 * 60_000;

async function fill(clip: Clip): Promise<void> {
  const notify = () => clip.wake.splice(0).forEach((w) => w());
  try {
    const { res, stop, by } = await openVoice(clip.text, clip.lang);
    try {
      const reader = res.body!.getReader();
      for (let r = await reader.read(); !r.done; r = await reader.read()) {
        // The reply's length and language, never its words: to see whether long replies start late.
        if (!clip.chunks.length) console.log(`tts: first sound in ${Date.now() - clip.at} ms (${clip.text.length} chars, ${clip.lang}${by === "sarvam" ? "" : `, ${by}`})`);
        clip.chunks.push(Buffer.from(r.value));
        notify();
      }
    } finally {
      stop();
    }
  } catch (err) {
    clip.error = err instanceof SpeechError ? err.message : "stream broke";
    console.error(`tts: ${clip.error}`);
  }
  clip.done = true;
  notify();
}

/** Starts making the audio now, so it is ready by the time the browser asks. */
export function startSpeech(text: string, lang: Lang): string {
  const now = Date.now();
  for (const [id, c] of clips) if (now - c.at > CLIP_TTL_MS) clips.delete(id);
  const id = randomUUID().replaceAll("-", "");
  const clip: Clip = { text, lang, chunks: [], done: false, error: null, wake: [], at: now };
  clips.set(id, clip);
  void fill(clip);
  return id;
}

export const getClip = (id: string) => clips.get(id);

/** Tries a failed clip again; returns false when it had not failed. */
export function retryClip(clip: Clip): boolean {
  if (!clip.done || !clip.error) return false;
  Object.assign(clip, { chunks: [], done: false, error: null, at: Date.now() });
  void fill(clip);
  return true;
}

const changed = (clip: Clip) => new Promise<void>((r) => clip.wake.push(r));

/** Resolves once there is audio to send or the clip has ended. */
export async function firstAudio(clip: Clip): Promise<void> {
  while (!clip.chunks.length && !clip.done) await changed(clip);
}

export async function wholeClip(clip: Clip): Promise<Buffer> {
  while (!clip.done) await changed(clip);
  if (clip.error && !clip.chunks.length) throw new SpeechError(clip.error);
  return Buffer.concat(clip.chunks);
}

export function clipStream(clip: Clip): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream({
    async pull(ctl) {
      while (i >= clip.chunks.length && !clip.done) await changed(clip);
      if (i < clip.chunks.length) ctl.enqueue(clip.chunks[i++]);
      else if (clip.error) ctl.error(new SpeechError(clip.error));
      else ctl.close();
    },
  });
}
