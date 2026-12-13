// Hearing test: which speech-to-text setting understands Telugu, English and mixed speech best.
// The 15 eval utterances are spoken by two Bulbul voices, copied with shop noise, and joined by
// any real recordings in eval/audio/real (see README). Each clip goes through each setting,
// then through the app's understanding; a clip passes when the intent, date and time are right.
//
//   render  (container, needs SARVAM_API_KEY):  node scripts/hearing.ts render
//   noise   (host, needs ffmpeg):               node scripts/hearing.ts noise
//   score   (container, both keys):             node scripts/hearing.ts score
// About ₹15 for a full run.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { understand } from "../src/core/intent.ts";
import { synthesize, transcribe, type Voice } from "../src/ai/sarvam.ts";
import { checkIntent, load, pool } from "./check.ts";

const utterances = load("eval/utterances.json");
const VOICES: Record<string, Voice> = {
  pooja: { model: "bulbul:v4-flash", speaker: "pooja_te_conversation" },
  tarun: { model: "bulbul:v4-flash", speaker: "tarun_te_narration" },
};
const MODES = {
  "auto + transcribe": { language_code: "unknown", mode: "transcribe" },
  "auto + codemix": { language_code: "unknown", mode: "codemix" },
  "te-IN + codemix": { language_code: "te-IN", mode: "codemix" },
};
const DIR = { synth: "eval/audio/synth", noisy: "eval/audio/noisy", real: "eval/audio/real" };

async function render() {
  mkdirSync(DIR.synth, { recursive: true });
  await pool(utterances.flatMap((u) => Object.keys(VOICES).map((v) => [u, v] as const)), 4, async ([u, v]) => {
    const { res, stop } = await synthesize(u.say ?? u.text, u.expect.lang, VOICES[v]);
    writeFileSync(`${DIR.synth}/${u.id}~${v}.mp3`, Buffer.from(await res.arrayBuffer()));
    stop();
  });
  console.log(`rendered ${utterances.length * 2} clips to ${DIR.synth}`);
}

// Pink noise about 10 dB under the voice: a fan, traffic and talk in a small shop.
function noise() {
  mkdirSync(DIR.noisy, { recursive: true });
  for (const f of readdirSync(DIR.synth)) {
    // amix halves each input, so the voice is doubled first (older ffmpeg has no normalize=0).
    execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", `${DIR.synth}/${f}`, "-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.12:seed=7",
      "-filter_complex", "[0]volume=2[v];[v][1]amix=inputs=2:duration=first", `${DIR.noisy}/${f}`]);
  }
  console.log(`mixed noise into ${readdirSync(DIR.noisy).length} clips in ${DIR.noisy}`);
}

type Clip = { file: string; set: "clean" | "noisy" | "real"; id: string };
function clips(): Clip[] {
  const out: Clip[] = [];
  for (const [set, dir] of [["clean", DIR.synth], ["noisy", DIR.noisy]] as const) {
    if (existsSync(dir)) for (const f of readdirSync(dir)) out.push({ file: `${dir}/${f}`, set, id: f.split("~")[0] });
  }
  // Real recordings: eval/audio/real/labels.json maps a file name to an utterance id.
  const labels = `${DIR.real}/labels.json`;
  if (existsSync(labels)) for (const [f, id] of Object.entries(JSON.parse(readFileSync(labels, "utf8")) as Record<string, string>)) out.push({ file: `${DIR.real}/${f}`, set: "real", id });
  return out;
}

const TYPES: Record<string, string> = { mp3: "audio/mpeg", wav: "audio/wav", webm: "audio/webm", ogg: "audio/ogg", m4a: "audio/mp4", mp4: "audio/mp4" };

async function score() {
  const all = clips();
  const now = new Date();
  const jobs = all.flatMap((c) => Object.keys(MODES).map((m) => [c, m as keyof typeof MODES] as const));
  console.log(`${all.length} clips x ${Object.keys(MODES).length} settings`);
  const rows = await pool(jobs, 4, async ([c, m]) => {
    const u = utterances.find((x) => x.id === c.id)!;
    const audio = new Blob([readFileSync(c.file)], { type: TYPES[c.file.split(".").pop()!] ?? "audio/mpeg" });
    const t0 = performance.now();
    let heard = "";
    try {
      heard = (await transcribe(audio, MODES[m])).text;
    } catch (err) {
      return { c, m, ok: false, why: `stt ${(err as Error).message}`, heard, ms: 0 };
    }
    const ms = Math.round(performance.now() - t0);
    const bad = checkIntent(u, (await understand(heard, now, !!u.awaiting)).intent, now);
    return { c, m, ok: !bad.length, why: bad.join(", "), heard, ms };
  });

  const sets = (["clean", "noisy", "real"] as const).filter((s) => all.some((c) => c.set === s));
  let md = `# Hearing test\n\nRun ${now.toISOString()}. Clips: ${sets.map((s) => `${all.filter((c) => c.set === s).length} ${s}`).join(", ")}. "clean" and "noisy" are Bulbul voices (${Object.values(VOICES).map((v) => v.speaker).join(", ")}) saying the 15 eval utterances, so they are cleaner than a phone in a shop; "real" are recordings in eval/audio/real. A clip passes when the app gets the intent, date, time and language right from what was heard.\n\n`;
  md += `| Setting | ${sets.map((s) => `${s} pass`).join(" | ")} | English | Telugu + mixed | median STT time |\n|---|${sets.map(() => "---|").join("")}---|---|---|\n`;
  for (const m of Object.keys(MODES)) {
    const mine = rows.filter((r) => r.m === m);
    const rate = (rs: typeof rows) => `${rs.filter((r) => r.ok).length}/${rs.length}`;
    const ms = mine.map((r) => r.ms).filter(Boolean).sort((a, b) => a - b);
    md += `| ${m} | ${sets.map((s) => rate(mine.filter((r) => r.c.set === s))).join(" | ")} | ${rate(mine.filter((r) => r.c.id.startsWith("en")))} | ${rate(mine.filter((r) => !r.c.id.startsWith("en")))} | ${ms[Math.floor(ms.length / 2)] ?? 0} ms |\n`;
  }
  md += `\n## Misses\n\n`;
  for (const r of rows.filter((x) => !x.ok)) md += `- ${r.m}, ${r.c.set} ${r.c.file.split("/").pop()}: ${r.why}. Heard: "${r.heard}"\n`;
  md += `\n## What each setting heard (clean, pooja)\n\n| Utterance | ${Object.keys(MODES).join(" | ")} |\n|---|${Object.keys(MODES).map(() => "---|").join("")}\n`;
  for (const u of utterances) {
    const cell = (m: string) => rows.find((r) => r.m === m && r.c.set === "clean" && r.c.file.endsWith(`${u.id}~pooja.mp3`))?.heard ?? "";
    md += `| ${u.id} | ${Object.keys(MODES).map(cell).join(" | ")} |\n`;
  }
  writeFileSync("eval/hearing.md", md);
  console.log(md.split("\n## Misses")[0]);
}

const cmd = process.argv[2];
if (cmd === "render") await render();
else if (cmd === "noise") noise();
else if (cmd === "score") await score();
else console.log("usage: node scripts/hearing.ts render|noise|score");
