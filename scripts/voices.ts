// Builds the /voices listening page: the same 3 replies in each Telugu-capable voice, so the
// voice is picked by ear. Bulbul v4 Flash has 4 Telugu voices; Bulbul v3's 37 speakers take
// any language, so each says one Telugu line, Saaras writes down what it heard, and the
// score is shown next to each voice. Every voice is listed (on 28 Nov 2026 all 41 were heard
// almost exactly, so the score cannot rank them); nothing is picked here.
//   docker compose run --rm -v ./scripts:/app/scripts -v ./public:/app/public trishar node scripts/voices.ts
// About ₹8 a run. Output: public/voices/manifest.json.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { istDate, respond, type Customer } from "../src/core/flow.ts";
import { synthesize, transcribe, TTS, type Voice } from "../src/ai/sarvam.ts";
import { pool } from "./check.ts";

const V4_TELUGU = ["kavitha_te_conversation", "kavitha_te_narration", "pooja_te_conversation", "tarun_te_narration"];
// Bulbul v3's full list, as the API returned it on 28 Nov 2026.
const V3 = "aditya ritu ashutosh priya neha rahul pooja rohan simran kavya amit dev ishita shreya ratan varun manan sumit roopa kabir aayan shubh advait anand tanya tarun sunny mani gokul vijay shruti suhani mohit kavitha rehan soham rupali".split(" ");
const TEST_LINE = "నమస్తే అండి, మీ సరుకులు రేపు సాయంత్రం సిద్ధంగా ఉంటాయి. దయచేసి షాప్ కి రండి.";

// How close what was heard is to what was said: 1 is identical.
function likeness(a: string, b: string): number {
  const clean = (s: string) => [...s.replace(/[\s.,!?।]/g, "")];
  const [x, y] = [clean(a), clean(b)];
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const row = [i];
    for (let j = 1; j <= y.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = row;
  }
  return Math.round((1 - prev[y.length] / Math.max(x.length, y.length)) * 100) / 100;
}

async function say(text: string, lang: "te" | "en", v: Voice): Promise<Buffer> {
  const { res, stop } = await synthesize(text, lang, v);
  try {
    return Buffer.from(await res.arrayBuffer());
  } finally {
    stop();
  }
}

// 1. Round trip: each candidate says the Telugu line; Saaras (Telugu, plain) writes it down.
const candidates: Voice[] = [
  ...V4_TELUGU.map((speaker) => ({ model: "bulbul:v4-flash", speaker })),
  ...V3.map((speaker) => ({ model: "bulbul:v3", speaker })),
];
const trips = await pool(candidates, 4, async (v) => {
  try {
    const audio = await say(TEST_LINE, "te", v);
    const heard = (await transcribe(new Blob([audio as Uint8Array<ArrayBuffer>], { type: "audio/mpeg" }), { language_code: "te-IN", mode: "transcribe" })).text;
    return { ...v, score: likeness(heard, TEST_LINE), heard };
  } catch (err) {
    return { ...v, score: 0, heard: `failed: ${(err as Error).message}` };
  }
});

// 2. The 3 replies, exactly as the app says them.
const customers: Customer[] = JSON.parse(readFileSync("data/customers.json", "utf8"));
const now = new Date();
const first = () => 0;
const replies = [
  { id: "list-te", label: "Pending list (Tenglish)", lang: "te" as const, text: respond({ intent: "list_pending", date: null, time: null, lang: "te" }, {}, now, customers, () => {}, { rng: first }).speech },
  { id: "readback-te", label: "Read-back (Tenglish)", lang: "te" as const, text: respond({ intent: "set_reminder", date: istDate(now, 1), time: "10:00", lang: "te" }, {}, now, customers, () => {}, { rng: first }).speech },
  { id: "readback-en", label: "Read-back (English)", lang: "en" as const, text: respond({ intent: "set_reminder", date: istDate(now, 1), time: "10:00", lang: "en" }, {}, now, customers, () => {}, { rng: first }).speech },
  // Heard on this page only: Trishar itself speaks Telugu and English. Sarvam gets e.g. hi-IN.
  { id: "list-hi", label: "Pending list (Hindi)", lang: "hi", text: "आज 5 ग्राहकों का फ़ॉलो-अप बाकी है। रमेश, लक्ष्मी, वेंकटेश, सुनीता और प्रसाद।" },
  { id: "list-ta", label: "Pending list (Tamil)", lang: "ta", text: "இன்று 5 வாடிக்கையாளர்களுக்கு follow-up நிலுவையில் உள்ளது. ரமேஷ், லக்ஷ்மி, வெங்கடேஷ், சுனிதா மற்றும் பிரசாத்." },
  { id: "list-ml", label: "Pending list (Malayalam)", lang: "ml", text: "ഇന്ന് 5 ഉപഭോക്താക്കൾക്ക് follow-up ബാക്കിയുണ്ട്. രമേഷ്, ലക്ഷ്മി, വെങ്കിടേഷ്, സുനിത, പ്രസാദ്." },
  { id: "list-kn", label: "Pending list (Kannada)", lang: "kn", text: "ಇಂದು 5 ಗ್ರಾಹಕರಿಗೆ follow-up ಬಾಕಿ ಇದೆ. ರಮೇಶ್, ಲಕ್ಷ್ಮಿ, ವೆಂಕಟೇಶ್, ಸುನೀತಾ ಮತ್ತು ಪ್ರಸಾದ್." },
];

// 3. The manifest. Audio is made on first play by /api/voice-sample and kept on disk, so a
// voice nobody listens to costs nothing.
mkdirSync("public/voices", { recursive: true });
writeFileSync("public/voices/manifest.json", JSON.stringify({
  generated: now.toISOString(),
  settings: TTS,
  testLine: TEST_LINE,
  replies,
  voices: trips.map((t) => ({ model: t.model, speaker: t.speaker, value: `${t.model}/${t.speaker}`, roundTrip: t.score })),
}, null, 2));
console.log("round trip (1 = heard exactly):");
for (const t of [...trips].sort((a, b) => b.score - a.score)) console.log(`  ${t.score.toFixed(2)} ${t.model}/${t.speaker}`);
