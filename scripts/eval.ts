// Eval: 15 utterances (Telugu, English, mixed) through the understanding paths, then the
// replies they lead to. Run inside the container so the keys stay there:
//   docker compose run --rm -v ./scripts:/app/scripts -v ./eval:/app/eval trishar node scripts/eval.ts
// Writes eval/results.md. Claude costs well under ₹1 a run.
import { readFileSync, writeFileSync } from "node:fs";
import { claudeOn } from "../src/ai/claude.ts";
import { askClaude, rules, understand } from "../src/core/intent.ts";
import { IN_RANGE, istDate, respond, type Customer, type Intent, type Session } from "../src/core/flow.ts";
import { spokenWhen } from "../src/core/mouth.ts";
import { checkIntent, load, type Utterance } from "./check.ts";
// The 15 are the headline. The 5 unseen phrasings were written after the rules, to show
// what happens to words the rules do not know.
const utterances: Utterance[] = [...load("eval/utterances.json"), ...load("eval/unseen.json"), ...load("eval/filters.json")];
const customers: Customer[] = JSON.parse(readFileSync("data/customers.json", "utf8"));
const due = customers.filter((c) => c.followUp);
const now = new Date();

// The reply the intent leads to, checked against the speech rules.
function checkReply(u: Utterance, got: Intent): string[] {
  const bad: string[] = [];
  const s: Session = {};
  let saved = 0;
  const save = (r: unknown[]) => (saved += r.length);
  if (u.awaiting) respond({ intent: "set_reminder", date: istDate(now, 1), time: "10:00", lang: got.lang }, s, now, customers, save);
  const r = respond(got, s, now, customers, save);
  const names = due.map((c) => (got.lang === "te" ? c.name_te : c.name));
  if (got.lang === "te" && /Ramesh|Lakshmi|Prasad/.test(r.speech)) bad.push("English names in Telugu speech");
  if (got.intent === "list_pending") {
    // Exactly the customers the asked-for range covers: no one missing, no one extra.
    const want = due.filter((c) => IN_RANGE[u.expect.range ?? "all"](c.dueInDays ?? 0)).map((c) => (got.lang === "te" ? c.name_te : c.name));
    if (!want.every((n) => r.speech.includes(n))) bad.push("names missing");
    if (names.some((n) => !want.includes(n) && r.speech.includes(n))) bad.push("names that are not due");
  }
  if (got.intent === "set_reminder" && u.expect.time) {
    const at = new Date(`${istDate(now, u.expect.day ?? 1)}T${u.expect.time}:00+05:30`);
    if (!names.every((n) => r.speech.includes(n))) bad.push("names missing");
    if (!r.speech.includes(spokenWhen(at, now, got.lang))) bad.push("day and time missing from speech");
    if (!/\d{1,2}:\d{2}/.test(r.display)) bad.push("no clock time on screen");
  }
  if (got.intent === "confirm" && u.awaiting && (!r.display.startsWith("Done") || saved !== 5)) bad.push("not saved / no Done");
  if (got.intent === "cancel" && (saved !== 0 || s.proposal)) bad.push("cancel kept or saved");
  if (got.intent === "list_pending" && respond(got, s, now, customers, save).speech === r.speech) bad.push("same wording twice");
  return bad;
}

type Row = { id: string; kind: string; ok: boolean; why: string; ms: number };
async function run(name: string, read: (u: Utterance) => Promise<Intent>): Promise<Row[]> {
  const rows: Row[] = [];
  for (const u of utterances) {
    const t0 = performance.now();
    const got = await read(u);
    const ms = Math.round(performance.now() - t0);
    const bad = [...checkIntent(u, got, now), ...checkReply(u, got)];
    rows.push({ id: u.id, kind: u.kind, ok: !bad.length, why: bad.join(", "), ms });
  }
  const main = rows.filter((r) => r.kind !== "Unseen");
  const main15 = main.filter((r) => r.kind !== "Filter");
  console.log(`${name}: ${main15.filter((r) => r.ok).length}/${main15.length} pass, unseen ${rows.filter((r) => r.kind === "Unseen" && r.ok).length}/5, filters ${rows.filter((r) => r.kind === "Filter" && r.ok).length}/12`);
  return rows;
}

const paths: [string, (u: Utterance) => Promise<Intent>][] = [
  ["App (quick rules, then Claude)", async (u) => (await understand(u.text, now, !!u.awaiting)).intent],
  ["Claude only", async (u) => (await askClaude(u.text, now, !!u.awaiting)).intent],
  ["Quick rules only (demo mode)", async (u) => rules(u.text, now)],
];
if (!claudeOn) console.log("ANTHROPIC_API_KEY missing: the Claude rows fall back to the rules.");

const results: [string, Row[]][] = [];
for (const [name, read] of paths) results.push([name, await run(name, read)]);

const p50 = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
let md = `# Eval results\n\nRun ${now.toISOString()} on 15 utterances (5 Telugu, 5 English, 5 mixed) plus 5 unseen phrasings written after the rules and 12 date-filter phrasings (today, tomorrow, overdue, this week; Telugu, English, mixed). A row passes when the intent, date, time and language are right **and** the reply follows the speech rules (Telugu names in Telugu script, the day and time in the spoken line, saved only after yes).\n\n`;
md += `| Path | Pass (15) | Telugu | English | Mixed | Unseen | Filters | p50 time |\n|---|---|---|---|---|---|---|---|\n`;
for (const [name, rows] of results) {
  const by = (k: string) => `${rows.filter((r) => r.kind === k && r.ok).length}/5`;
  const main = rows.filter((r) => ["Telugu", "English", "Mixed"].includes(r.kind));
  const pass = main.filter((r) => r.ok).length;
  const filters = `${rows.filter((r) => r.kind === "Filter" && r.ok).length}/12`;
  md += `| ${name} | ${pass}/15 (${Math.round((pass / 15) * 100)}%) | ${by("Telugu")} | ${by("English")} | ${by("Mixed")} | ${by("Unseen")} | ${filters} | ${p50(rows.map((r) => r.ms))} ms |\n`;
}
for (const [name, rows] of results) {
  const failed = rows.filter((r) => !r.ok);
  md += `\n## ${name}\n\n${failed.length ? failed.map((r) => `- ${r.id}: ${r.why}`).join("\n") : "All pass."}\n`;
}
writeFileSync("eval/results.md", md);
console.log("wrote eval/results.md");
