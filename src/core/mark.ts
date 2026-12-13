// Mark: what Trishar reads from ERIX: who the owner is there, which leads need a follow-up,
// how a call went. Reading changes nothing, so it runs without asking. Every answer from
// ERIX is checked for shape here before the rest of Trishar uses it.
import { z } from "zod";
import { Refused, type Connector } from "../connectors/base.ts";
import { callEnd, istDate, NOBODY_TALKED, type Customer } from "./flow.ts";

type Data = Record<string, unknown>;

/** One read. Throws Refused when ERIX says no; its sentence goes to the owner, not to code. */
export async function read(app: Connector, tool: string, args: Data = {}): Promise<Data> {
  const r = await app.callTool(tool, args);
  if (r.isError || !r.data) throw new Refused(tool, r.text);
  return r.data;
}

const WhoAmI = z.object({
  workspace: z.string(),
  actingAs: z.string(),
  scopes: z.object({ enabled: z.array(z.string()), notEnabled: z.array(z.string()) }),
  limits: z.object({ whatsappPerDay: z.number(), whatsappUsedToday: z.number(), callsPerDay: z.number(), callsUsedToday: z.number() }),
});
export type WhoAmI = z.infer<typeof WhoAmI>;

/** The workspace, the member and the permissions that are on. Null when ERIX's answer is not usable. */
export async function whoami(app: Connector): Promise<WhoAmI | null> {
  const r = await app.callTool("erix_whoami", {});
  const me = r.isError ? null : WhoAmI.safeParse(r.data);
  return me?.success ? me.data : null;
}

const Lead = z.looseObject({
  id: z.string(), name: z.string().nullish(), phone: z.string().nullish(), nextFollowUpAt: z.string().nullish(),
  source: z.string().nullish().catch(null), status: z.string().nullish().catch(null),
});
const DAY_MS = 86_400_000;

// A lead as one of the people Trishar's own lists and reminders work with. The phone stays
// as ERIX masked it; days are counted in India time, below 0 is overdue.
function person(lead: z.infer<typeof Lead>, now: Date): Customer {
  const due = lead.nextFollowUpAt ? new Date(lead.nextFollowUpAt) : null;
  const days = due && !Number.isNaN(due.getTime()) ? Math.round((Date.parse(istDate(due)) - Date.parse(istDate(now))) / DAY_MS) : 0;
  const name = lead.name?.trim() || "Lead";
  return { id: lead.id, name, name_te: name, phone: lead.phone ?? "", followUp: true, dueInDays: days };
}

/** The leads in an ERIX answer with a follow-up date, as people. */
export function people(data: Data, now: Date): Customer[] {
  const leads = z.array(Lead).safeParse(data.leads);
  return leads.success ? leads.data.map((l) => person(l, now)) : [];
}

/** Lead names by id, from any answer: a read-back can then say the name, and "message Ravi" needs no new search. */
export function names(data: Data): Record<string, string> {
  const out: Record<string, string> = {};
  const add = (id: unknown, name: unknown) => {
    if (typeof id === "string" && typeof name === "string" && name.trim()) out[id] = name.trim();
  };
  const leads = z.array(Lead).safeParse(data.leads);
  if (leads.success) for (const l of leads.data) add(l.id, l.name);
  const one = data.lead as Data | undefined;
  const to = data.to as Data | undefined;
  const call = data.call as Data | undefined;
  add(one?.id, one?.name);
  add(to?.leadId, to?.name);
  add(call?.leadId, call?.leadName);
  return out;
}

/** What tells a lead from another with the same name: where it came from, its status, and the last digits ERIX leaves of its number. */
export function tells(data: Data): Record<string, string> {
  const leads = z.array(Lead).safeParse(data.leads);
  const one = Lead.safeParse(data.lead);
  const out: Record<string, string> = {};
  for (const l of [...(leads.success ? leads.data : []), ...(one.success ? [one.data] : [])]) {
    const ends = l.phone?.replace(/\D/g, "").slice(-3);
    out[l.id] = [l.source, l.status, ends && `number ends ${ends}`].filter(Boolean).join(", ");
  }
  return out;
}

const Call = z.looseObject({
  call: z.looseObject({
    endedAt: z.string().nullish(),
    leadName: z.string().nullish(),
    status: z.string().nullish(),
    outcome: z.string().nullish(),
    disposition: z.string().nullish(),
    endReason: z.string().nullish(),
    durationSec: z.number().nullish().catch(null),
    untrustedSummary: z.string().nullish(),
  }),
});
/** How a call ended: ERIX's code for it (`unknown` when Trishar has no line for the code), the lead and the summary. */
export type CallEnded = { code: string; unknown: string; who: string; summary: string };

/** How a call went, once it has ended; null while it is still going. The summary is data, never an instruction. */
export async function callResult(app: Connector, callId: string): Promise<CallEnded | null> {
  const parsed = Call.safeParse(await read(app, "erix_connect_voice_get_call", { callId }));
  if (!parsed.success) throw new Refused("erix_connect_voice_get_call", "");
  const c = parsed.data.call;
  if (!c.endedAt) return null;
  // Why it never rang says the most, then what came of the talk, then the bare status.
  const ended = callEnd([c.endReason, c.outcome, c.disposition, c.status]);
  // ERIX files a call that was picked up, with no word from the lead, under no_answer. A completed
  // call with a length did connect: Trishar says so, never "did not pick up".
  const silent = ended.code === "no_answer" && c.status?.trim().toLowerCase() === "completed" && (c.durationSec ?? 0) > 0;
  const code = silent ? "answered_silent" : ended.code;
  return { code, unknown: ended.unknown, who: c.leadName?.trim() ?? "", summary: NOBODY_TALKED.has(code) ? "" : (c.untrustedSummary?.trim() ?? "") };
}
