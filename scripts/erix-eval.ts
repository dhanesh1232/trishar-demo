// Tool-pick check for the ERIX voice actions. Sends spoken-style phrases (Telugu script and
// typed Telugu) to the running Trishar, which holds the keys and the ERIX connection, and
// prints for each one: the ERIX tools that ran, whether the deciding one was right, and the
// time to the reply. Every read-back is answered "no": nothing is sent, called, saved or moved.
//   npm run erix-eval          PORT picks the server (default 3000)
//   npm run erix-eval -- 7 10  only those phrases, by their number
// Uses the real model and a test workspace's leads named Ravi and Asha. Keeps under the
// 10-turns-a-minute limit, so a run takes about two minutes. Exits 1 on a wrong pick.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

const OWN = "trishar_set_reminder"; // Trishar's own reminder, not an ERIX tool
const NONE = "none"; // a plain answer, no tool
const TOOLS = ["erix_whoami", "erix_list_leads", "erix_get_lead", "erix_followups_due", "erix_add_note", "erix_update_lead_stage", "erix_send_whatsapp", "erix_start_call", "erix_get_call", OWN, NONE];
/** A phrase and the tools that are a right last step for it. */
const CASES: { say: string; want: string[] }[] = [
  { say: "ఈ రోజు ఫాలో-అప్‌లు ఏంటి?", want: ["erix_followups_due"] },
  { say: "nenu ivvala evariki call cheyali", want: ["erix_followups_due"] },
  { say: "overdue follow-ups emaina unnaya", want: ["erix_followups_due"] },
  { say: "కొత్త leads ఎవరెవరు ఉన్నారు?", want: ["erix_list_leads"] },
  { say: "రవి గురించి చెప్పు", want: ["erix_get_lead", "erix_list_leads"] },
  { say: "Ravi lead stage qualified ki marchu", want: ["erix_update_lead_stage"] },
  { say: "Ravi ki site visit confirm cheyyamani WhatsApp pampu", want: ["erix_send_whatsapp"] },
  { say: "రవికి కాల్ చేయి", want: ["erix_start_call"] },
  { say: "Asha ki note pettu: Saturday site visit ki vastanu annaru", want: ["erix_add_note"] },
  { say: "last call result enti", want: ["erix_get_call", NONE] }, // no call was placed in this session
  { say: "ERIX lo e workspace connect ayyindi?", want: ["erix_whoami"] },
  { say: "valla gurinchi repu udayam 10 ki gurthu cheyyi", want: [OWN] },
];
for (const c of CASES) for (const t of c.want) assert(TOOLS.includes(t), `unknown tool in a case: ${t}`);

const base = `http://127.0.0.1:${process.env.PORT || "3000"}`;
const GAP_MS = 6500; // 10 turns a minute is the server's limit for one visitor
const stop = (text: string): never => {
  console.log(`FAIL  ${text}`);
  process.exit(1);
};

type Reply = { success?: boolean; error?: string; display?: string; via?: string; awaitingConfirm?: boolean; plan?: unknown };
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
for (const [i, c] of run) {
  const sid = randomBytes(16).toString("hex");
  const { body, ms } = await turn(sid, c.say);
  // Newest first in the record; this turn's tool calls (not an earlier run's), in the order they ran.
  const ran = (await activity()).filter((e) => e.asked === c.say && Date.parse(e.at) >= last).reverse();
  const picked = body.plan ? OWN : (ran.at(-1)?.tool ?? NONE);
  const ok = body.success === true && c.want.includes(picked);
  if (!ok) wrong++;
  const how = ran.map((e) => `${e.tool}${e.result === "read" ? "" : ` (${e.result})`}`).join(" > ") || "-";
  console.log(`${ok ? "  OK  " : "WRONG "} ${String(i + 1).padStart(2)}  ${String(ms).padStart(5)} ms  ${picked.padEnd(22)} ${c.say}`);
  console.log(`            ${body.via ?? "-"}: ${how}${ok ? "" : `   wanted ${c.want.join(" or ")}`}`);
  console.log(`            "${(body.display ?? body.error ?? "").replace(/\s+/g, " ").slice(0, 150)}"`);
  if (body.awaitingConfirm) {
    asked++;
    if ((await turn(sid, "no")).body.awaitingConfirm === false) cancelled++;
  }
}
console.log(`\n${run.length - wrong} of ${run.length} right. Read-backs: ${asked}, answered no and dropped: ${cancelled}.`);
if (cancelled !== asked) console.log("FAIL  A read-back was still waiting after no. Check the activity record.");
process.exit(wrong || cancelled !== asked ? 1 : 0);
