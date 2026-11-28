// Sarvam speech: Saaras for speech-to-text, Bulbul for text-to-speech. Same models and
// fields as ECOD core-agent. The key comes only from the environment.
import type { Lang } from "./flow.ts";

const BASE = "https://api.sarvam.ai";
const key = process.env.SARVAM_API_KEY;
export const voiceOn = Boolean(key);

async function call(path: string, body: FormData | string): Promise<Response> {
  const headers: Record<string, string> = { "api-subscription-key": key ?? "" };
  if (typeof body === "string") headers["content-type"] = "application/json";
  const res = await fetch(BASE + path, { method: "POST", headers, body, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) {
    const detail = await res.json().then((j) => j?.error?.message ?? "", () => "");
    throw new Error(`Sarvam ${path} HTTP ${res.status}${detail ? `: ${String(detail).slice(0, 120)}` : ""}`);
  }
  return res;
}

export async function transcribe(audio: Blob): Promise<string> {
  const form = new FormData();
  form.append("file", audio, "turn");
  form.append("model", "saaras:v4");
  // codemix: English words stay in Latin letters, Telugu words in Telugu script.
  form.append("mode", "codemix");
  form.append("language_code", "te-IN");
  const data = await (await call("/speech-to-text", form)).json();
  return String(data.transcript ?? "").trim();
}

// Returns a base64 WAV. The streaming endpoint is the one core-agent runs on Bulbul v4.
export async function speak(text: string, lang: Lang): Promise<string> {
  const res = await call(
    "/text-to-speech/stream",
    JSON.stringify({
      text,
      language_code: lang === "te" ? "te-IN" : "en-IN",
      model: "bulbul:v4-flash",
      speaker: "kavitha_te_conversation",
      output_audio_codec: "wav",
    }),
  );
  return Buffer.from(await res.arrayBuffer()).toString("base64");
}
