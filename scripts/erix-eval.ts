// Tool-pick check for the ERIX voice actions. Sends spoken-style phrases (Telugu script and
// typed Telugu) to the running Trishar, which holds the keys and the ERIX connection, and
// prints for each one: the ERIX tools that ran, whether the deciding one was right, and the
// time to the reply. The phrases run as one conversation, as an owner would have it, so a lead
// found once is not searched for again. Every read-back is answered "no": nothing is sent,
// called, saved or moved. Phrase 13 and the last four also check the WhatsApp draft itself: it
// must say what the owner meant and never more (a request stays a request, a statement stays a
// statement, no added date or promise).
//   npm run erix-eval          PORT picks the server (default 3000)
//   npm run erix-eval -- 7 10  only those phrases, by their number
// Uses the real model and a test workspace's leads named Ravi and Asha. Keeps under the
// 10-turns-a-minute limit, so a run takes about two minutes. Exits 1 on a wrong pick.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

const OWN = "trishar_set_reminder"; // Trishar's own reminder, not an ERIX tool
const NONE = "none"; // a plain answer, no tool
const TOOLS = ["erix_whoami", "erix_crm_contacts_list", "erix_crm_contacts_get", "erix_crm_followups_due", "erix_crm_notes_add", "erix_crm_contacts_move_stage", "erix_connect_whatsapp_send", "erix_connect_voice_start_call", "erix_connect_voice_get_call", OWN, NONE];
const ASKS = /\?|cheyyagalara|cheyagalara|chestara|please confirm|చేయగలరా|చేస్తారా/i; // the draft asks the lead for something
const CLOCK = /\d{1,2}\s*(:\d\d|am\b|pm\b|ki\b|గంటల)/i; // a time the owner never said
const DAY = /\b(mon|tues|wednes|thurs|fri|satur|sun)day\b|varam\b|వారం|\d/i; // a day or date the owner never said
/**
 * A phrase, the tools that are a right last step for it, and the owner's answer when Trishar asks
 * why or what to say. `draft`: what the WhatsApp text must hold (`keep`) and must not (`never`).
 */
const CASES: { say: string; want: string[]; then?: string; draft?: { keep: RegExp; never: RegExp[] } }[] = [
  { say: "ఈ రోజు ఫాలో-అప్‌లు ఏంటి?", want: ["erix_crm_followups_due"] },
  { say: "valla gurinchi repu udayam 10 ki gurthu cheyyi", want: [OWN] }, // "them" is the list just read: needs a follow-up due today
  { say: "nenu ivvala evariki call cheyali", want: ["erix_crm_followups_due"] },
  { say: "overdue follow-ups emaina unnaya", want: ["erix_crm_followups_due"] },
  { say: "కొత్త leads ఎవరెవరు ఉన్నారు?", want: ["erix_crm_contacts_list"] },
  { say: "రవి గురించి చెప్పు", want: ["erix_crm_contacts_get", "erix_crm_contacts_list"] },
  { say: "Ravi lead stage qualified ki marchu", want: ["erix_crm_contacts_move_stage"] },
  { say: "Ravi ki site visit confirm cheyyamani WhatsApp pampu", want: ["erix_connect_whatsapp_send"] },
  { say: "రవికి కాల్ చేయి", want: ["erix_connect_voice_start_call"], then: "Saturday site visit confirm cheyyadaniki" }, // no reason given: Trishar must ask
  { say: "Asha ki note pettu: Saturday site visit ki vastanu annaru", want: ["erix_crm_notes_add"] },
  { say: "last call result enti", want: ["erix_connect_voice_get_call", NONE] }, // no call was placed in this session
  { say: "ERIX lo e workspace connect ayyindi?", want: ["erix_whoami"] },
  // Nothing to say given: Trishar must ask. The answer is a statement (it is confirmed, tomorrow at 11): the draft does not turn it into a request.
  { say: "Asha ki WhatsApp pampu", want: ["erix_connect_whatsapp_send"], then: "repu 11 ki site visit confirm ani cheppu", draft: { keep: /11/, never: [ASKS] } },
  // Ask to confirm: the lead is asked. The draft never says the visit is already confirmed.
  {
    say: "Ravi ni site visit confirm cheyyamani adugutu WhatsApp pampu",
    want: ["erix_connect_whatsapp_send"],
    draft: {
      keep: /\?|cheyyandi|cheyandi|cheyyagalara|cheyagalara|chestara|cheppandi|please confirm|చేయండి|చేయగలరా|చేస్తారా|చెప్పండి/i,
      never: [/confirm\s*(chesamu|chesam|chesanu|chesaamu|ayindi|aindi|ayyindi|ayipoyindi)|(is|was|has been|have|we) confirmed|కన్ఫర్మ్\s*(చేశాము|చేసాము|చేశాం|అయింది|అయ్యింది)|నిర్ధారించాము/i, CLOCK],
    },
  },
  // Reminder: tomorrow's visit, no time was said, nothing is confirmed.
  {
    say: "Asha ki repu site visit undani reminder WhatsApp pampu",
    want: ["erix_connect_whatsapp_send"],
    draft: { keep: /repu|రేపు|tomorrow/i, never: [CLOCK, /confirm|కన్ఫర్మ్|నిర్ధారి/i] },
  },
  // Reschedule request: a question to the lead. No new day is named and nothing is moved yet.
  {
    say: "Ravi ki site visit vere roju ki marchukovacha ani adugutu WhatsApp pampu",
    want: ["erix_connect_whatsapp_send"],
    draft: {
      keep: /\?|cheppandi|cheppagalara|చెప్పండి|చెప్పగలరా/i,
      never: [DAY, /marchamu|marchesamu|marchanu|rescheduled|(has|have) been (moved|changed)|మార్చాము|మార్చేశాము/i],
    },
  },
  // Thank-you: thanks only. No date, offer or next step is added.
  {
    say: "Asha ki site visit ki vachinanduku thanks ani WhatsApp pampu",
    want: ["erix_connect_whatsapp_send"],
    draft: { keep: /thank|dhanyavad|ధన్యవాద|కృతజ్ఞత/i, never: [DAY, /repu|రేపు|tomorrow|offer|discount|confirm|కన్ఫర్మ్/i] },
  },
];
for (const c of CASES) for (const t of c.want) assert(TOOLS.includes(t), `unknown tool in a case: ${t}`);
// On a real ERIX often one test lead only has an open WhatsApp window: EVAL_LEAD=Ravi asks every phrase about that lead.
const LEAD = process.env.EVAL_LEAD;
if (LEAD) for (const c of CASES) c.say = c.say.replace(/\bAsha\b/g, LEAD);

const base = `http://127.0.0.1:${process.env.PORT || "3000"}`;
const GAP_MS = 6500; // 10 turns a minute is the server's limit for one visitor
const stop = (text: string): never => {
  console.log(`FAIL  ${text}`);
  process.exit(1);
};

type Reply = { success?: boolean; error?: string; display?: string; via?: string; awaitingConfirm?: boolean; plan?: unknown; saved?: boolean; erix?: { ask?: { kind?: string; what?: string } } };
type Entry = { at: string; asked: string; tool: string; result: string };
let last = 0;
/** One typed turn. A phrase that needs Claude answers in lines: the reply is the last one. */
async function turn(sid: string, text: string): Promise<{ body: Reply; ms: number }> {
  const wait = last + GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  last = Date.now();
  const res = await fetch(`${base}/api/turn`, {
    method: "POST",
    headers: { "x-session": sid, "content-type": "application/json" },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(60_000),
  });
  const lines = (await res.text()).trim().split("\n");
  const ms = Date.now() - last;
  try {
    return { body: JSON.parse(lines.at(-1) ?? "") as Reply, ms };
  } catch {
    return { body: { success: false, error: `HTTP ${res.status}` }, ms };
  }
}
const activity = async (): Promise<Entry[]> =>
  ((await (await fetch(`${base}/api/activity`)).json()) as { entries?: Entry[] }).entries ?? [];

const state = await fetch(`${base}/api/connections/erix`)
  .then((r) => r.json() as Promise<{ state?: string }>)
  .catch(() => stop(`Trishar is not answering on ${base}. Start it with: npm start`));
if (state.state !== "connected") stop("ERIX is not connected. Press Connect ERIX on the page first.");

console.log(`ERIX tool picks on ${base}\n`);
let wrong = 0;
let asked = 0;
let cancelled = 0;
const only = process.argv.slice(2).map(Number);
const run = [...CASES.entries()].filter(([i]) => !only.length || only.includes(i + 1));
const sid = randomBytes(16).toString("hex");
const said = (b: Reply) => `"${(b.display ?? b.error ?? "").replace(/\s+/g, " ").slice(0, 150)}"`;
// Newest first in the record; one turn's tool calls (not an earlier run's), in the order they ran.
const ranFor = async (text: string) => (await activity()).filter((e) => e.asked === text && Date.parse(e.at) >= last).reverse();
const chain = (ran: Entry[]) => ran.map((e) => `${e.tool}${e.result === "read" ? "" : ` (${e.result})`}`).join(" > ") || "-";
for (const [i, c] of run) {
  let { body, ms } = await turn(sid, c.say);
  const ran = await ranFor(c.say);
  const picked = body.plan || body.saved ? OWN : (ran.at(-1)?.tool ?? NONE); // Trishar's own reminder: read back, or saved at once
  const ok = body.success === true && c.want.includes(picked);
  if (!ok) wrong++;
  console.log(`${ok ? "  OK  " : "WRONG "} ${String(i + 1).padStart(2)}  ${String(ms).padStart(5)} ms  ${picked.padEnd(22)} ${c.say}`);
  console.log(`            ${body.via ?? "-"}: ${chain(ran)}${ok ? "" : `   wanted ${c.want.join(" or ")}`}`);
  console.log(`            ${said(body)}`);
  // Trishar asked why to call or what to say: the owner answers, or says no so it does not wait.
  if (ran.at(-1)?.result === "question") {
    const answer = c.then ?? "no";
    ({ body, ms } = await turn(sid, answer));
    console.log(`            then ${String(ms).padStart(5)} ms  ${answer}`);
    console.log(`            ${body.via ?? "-"}: ${chain(await ranFor(answer))}`);
    console.log(`            ${said(body)}`);
  }
  if (c.draft) {
    // The text Trishar is about to read back: checked before the "no".
    const text = body.erix?.ask?.kind === "whatsapp" ? (body.erix.ask.what ?? "") : "";
    const broke = !text ? "no draft was read back" : !c.draft.keep.test(text) ? "the owner's intent is missing" : c.draft.never.some((r) => r.test(text)) ? "it says more than the owner did" : "";
    if (broke && ok) wrong++;
    console.log(`            draft ${broke ? `WRONG (${broke})` : "keeps the intent"}: "${text}"`);
  }
  if (body.awaitingConfirm) {
    asked++;
    if ((await turn(sid, "no")).body.awaitingConfirm === false) cancelled++;
  }
}
console.log(`\n${run.length - wrong} of ${run.length} right. Read-backs: ${asked}, answered no and dropped: ${cancelled}.`);
if (cancelled !== asked) console.log("FAIL  A read-back was still waiting after no. Check the activity record.");
process.exit(wrong || cancelled !== asked ? 1 : 0);
