// Time to first sound, measured against the running app (docker compose up), from the host.
// Voice turns send the eval clips; typed turns use phrasings the rules do not know, so they
// take the Claude path. Stays under the 10-turns-a-minute limit. About ₹5 a run.
//   node scripts/latency.ts [http://localhost:3000]
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const base = process.argv[2] ?? "http://localhost:3000";
const voiceClips = ["en1~pooja", "te2~pooja", "mx2~tarun", "en2~tarun", "te1~tarun", "mx1~pooja"];
const typed = ["Who do I still need to call back?", "Inka evariki call cheyyali?", "Ping them tomorrow at 10 am", "Repu poddunne padi ki valla gurinchi gurthu chey"];

async function once(body: FormData | string) {
  const headers: Record<string, string> = { "x-session": randomBytes(16).toString("hex") };
  if (typeof body === "string") headers["content-type"] = "application/json";
  const t0 = performance.now();
  const res = await fetch(`${base}/api/turn`, { method: "POST", headers, body });
  // A Claude turn streams two lines; the first one is when the page can play its filler.
  let tFiller: number | null = null;
  let text = "";
  const reader = res.body!.getReader();
  for (let c = await reader.read(); !c.done; c = await reader.read()) {
    text += new TextDecoder().decode(c.value);
    if (tFiller === null && text.includes('"thinking":true')) tFiller = Math.round(performance.now() - t0);
  }
  const r = JSON.parse(text.trim().split("\n").at(-1)!);
  const tReply = performance.now() - t0;
  if (!r.success) throw new Error(r.code);
  const audio = await fetch(`${base}/api/speech/${r.speechId}`);
  const sound = audio.body!.getReader();
  await sound.read(); // first bytes of sound
  const tSound = performance.now() - t0;
  await sound.cancel();
  return { tFiller, tReply: Math.round(tReply), tSound: Math.round(tSound), via: r.via as string };
}

const rows: { what: string; tFiller: number | null; tReply: number; tSound: number; via: string }[] = [];
for (const c of voiceClips) {
  const form = new FormData();
  form.append("audio", new Blob([readFileSync(`eval/audio/synth/${c}.mp3`)], { type: "audio/mpeg" }), "turn");
  rows.push({ what: `voice ${c}`, ...(await once(form)) });
}
for (const t of typed) rows.push({ what: `typed "${t}"`, ...(await once(JSON.stringify({ text: t }))) });

const p50 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const voice = rows.filter((r) => r.what.startsWith("voice"));
const claude = rows.filter((r) => r.via === "claude");
let md = `# Time to first sound\n\nMeasured ${new Date().toISOString()} from this machine against ${base}. "Filler" is when the first line of a Claude turn arrives: the page then plays a filler it already holds in memory. "Reply sound" is the first audio bytes of the reply after the upload starts. A phone adds the 0.9 s of quiet the mic waits for before sending, plus network.\n\n| Turn | Path | Filler | Reply text | Reply sound |\n|---|---|---|---|---|\n`;
for (const r of rows) md += `| ${r.what} | ${r.via} | ${r.tFiller === null ? "none" : `${r.tFiller} ms`} | ${r.tReply} ms | ${r.tSound} ms |\n`;
md += `\nVoice turns (speech-to-text, quick rules, voice): median first sound ${p50(voice.map((r) => r.tSound))} ms.\n`;
if (claude.length) md += `Turns that needed Claude (typed): filler at a median ${p50(claude.map((r) => r.tFiller ?? 0))} ms, reply sound at a median ${p50(claude.map((r) => r.tSound))} ms.\n`;
writeFileSync("eval/latency.md", md);
console.log(md);
