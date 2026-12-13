// Before/after audio for the same four replies, to judge the voice fix by ear.
//   before:       the first build's screen text sent to TTS (digits, long lines), its settings
//   after:        the new speech line (words, short, Telugu script names), new settings
//   after-digits: the new wording with digits and Sarvam's own number reading
//                 (enable_preprocessing), which Sarvam's guide recommends over words.
//                 Picked by the founder on 28 Nov 2026; the app now speaks this way, so
//                 "after" made today matches it.
//   docker compose run --rm -v ./scripts:/app/scripts -v ./samples:/app/samples trishar node scripts/samples.ts
// About ₹4 a run.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { istDate, respond, type Customer, type Lang } from "../src/core/flow.ts";
import { synthesize, voice } from "../src/ai/sarvam.ts";

const customers: Customer[] = JSON.parse(readFileSync("data/customers.json", "utf8"));
const now = new Date();
const at = new Date(`${istDate(now, 1)}T10:00:00+05:30`);
const teDay = new Intl.DateTimeFormat("te-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long" }).format(at);
const enDay = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "numeric", month: "long" }).format(at);
const first = { rng: () => 0 };
const say = (intent: "list_pending" | "set_reminder" | "confirm", lang: Lang) => {
  const s = {};
  if (intent === "confirm") respond({ intent: "set_reminder", date: istDate(now, 1), time: "10:00", lang }, s, now, customers, () => {}, first);
  return respond({ intent, date: istDate(now, 1), time: "10:00", lang }, s, now, customers, () => {}, first).speech;
};

const samples: { id: string; lang: Lang; before: string; after: string; digits: string }[] = [
  {
    id: "1-list-te", lang: "te",
    before: "5 మంది customers కి follow-up pending ఉంది: రమేష్, లక్ష్మి, వెంకటేష్, సునీత మరియు ప్రసాద్.",
    after: say("list_pending", "te"),
    digits: "5 మంది customers కి follow-up pending ఉంది. రమేష్, లక్ష్మి, వెంకటేష్, సునీత, ప్రసాద్.",
  },
  {
    id: "2-readback-te", lang: "te",
    before: `రమేష్, లక్ష్మి, వెంకటేష్, సునీత మరియు ప్రసాద్ కి రేపు, ${teDay}, ఉదయం 10 గంటలకు follow-up reminder పెడతాను. Save చేయమంటారా? అవును లేదా వద్దు అని చెప్పండి.`,
    after: say("set_reminder", "te"),
    digits: "సరే. రమేష్, లక్ష్మి, వెంకటేష్, సునీత, ప్రసాద్ కి, రేపు ఉదయం 10 గంటలకు reminder పెడతాను. పెట్టనా?",
  },
  {
    id: "3-readback-en", lang: "en",
    before: `I will set a follow-up reminder for Ramesh, Lakshmi, Venkatesh, Sunitha and Prasad, on ${enDay} (tomorrow) at 10:00 am. Shall I save it? Say yes or no.`,
    after: say("set_reminder", "en"),
    digits: "Okay. A reminder for Ramesh, Lakshmi, Venkatesh, Sunitha and Prasad, tomorrow at 10 AM. Shall I save it?",
  },
  {
    id: "4-done-te", lang: "te",
    before: "Done. 5 reminders save చేశాను.",
    after: say("confirm", "te"),
    digits: "Done. 5 reminders save చేశాను.",
  },
];

// The first build's request: same voice, WAV at the default rate, nothing else set.
const OLD = { output_audio_codec: "wav", speech_sample_rate: undefined, pace: undefined, enable_preprocessing: undefined };
for (const dir of ["before", "after", "after-digits"]) mkdirSync(`samples/${dir}`, { recursive: true });
async function render(path: string, text: string, lang: Lang, extra: Record<string, unknown>) {
  const { res, stop } = await synthesize(text, lang, voice, extra);
  writeFileSync(path, Buffer.from(await res.arrayBuffer()));
  stop();
}
for (const s of samples) {
  await render(`samples/before/${s.id}.wav`, s.before, s.lang, OLD);
  await render(`samples/after/${s.id}.mp3`, s.after, s.lang, {});
  await render(`samples/after-digits/${s.id}.mp3`, s.digits, s.lang, { enable_preprocessing: true });
}

let md = `# Before and after\n\nVoice for all three: \`${voice.model}/${voice.speaker}\` (the default until one is picked on /voices). Made ${now.toISOString()}.\n\n`;
md += "- **before**: the first build. Screen text sent to the voice, WAV at the default rate.\n- **after**: the new speech line (numbers and times as words, short sentences, Telugu-script names), MP3 at 24 kHz, pace 1.0.\n- **after-digits**: the new wording with digits and `enable_preprocessing`, which Sarvam's guide recommends. Compare with **after** to settle words vs digits by ear.\n\n";
for (const s of samples) md += `## ${s.id}\n\n- before: ${s.before}\n- after: ${s.after}\n- after-digits: ${s.digits}\n\n`;
writeFileSync("samples/README.md", md);
console.log(`wrote ${samples.length * 3} clips and samples/README.md`);
