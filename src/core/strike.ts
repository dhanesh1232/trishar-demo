// Strike: what Trishar does in ERIX: a note, a stage move, a WhatsApp message, a phone call.
// Always in two steps. `propose` changes nothing and returns what would happen; `carryOut`
// runs only after the owner's own yes (src/core/guard.ts), with exactly the proposed arguments.
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { Refused, type Connector } from "../connectors/base.ts";
import { read } from "./mark.ts";

type Args = Record<string, unknown>;
export type Kind = "whatsapp" | "call" | "note" | "stage";
export const STRIKE: Record<string, Kind> = {
  erix_connect_whatsapp_send: "whatsapp",
  erix_connect_voice_start_call: "call",
  erix_crm_notes_add: "note",
  erix_crm_contacts_move_stage: "stage",
};

/** A Strike that waits for the owner's answer. */
export type Pending = {
  tool: string;
  kind: Kind;
  args: Args; // exactly what was read back; the confirm sends these and nothing else
  confirmToken?: string; // ERIX's own token for a message or a call
  who: string; // the lead's name, as ERIX gave it
  what: string; // the message, the call's goal, the note or the stage
  at: number; // when it was read back
};

const Preview = z.looseObject({
  status: z.literal("preview"),
  to: z.looseObject({ name: z.string() }),
  confirmToken: z.string().min(1),
  message: z.string().optional(),
  goal: z.string().optional(),
  purpose: z.string().optional(),
  callingHoursOpen: z.boolean().optional(),
});
const DONE: Record<Kind, string> = { whatsapp: "sent", call: "queued", note: "saved", stage: "moved" };

/**
 * Step 1. Nothing is sent, called or changed. For a message or a call ERIX answers a preview:
 * who it goes to and what will be sent, with a token for step 2. A note and a stage move have
 * no preview in ERIX, so Trishar holds them itself until the owner answers.
 */
export async function propose(app: Connector, tool: string, args: Args, who: string, now: number): Promise<Pending | { closed: string }> {
  const kind = STRIKE[tool];
  if (kind === "note" || kind === "stage") {
    const what = args[kind === "note" ? "content" : "stage"];
    // A read-back must name the lead and say what changes: without both, nothing is proposed.
    if (!who || typeof what !== "string" || !what.trim()) throw new Refused(tool, "");
    // The key lets a retry of this one note reach ERIX twice and still save it once.
    return { tool, kind, args: kind === "note" ? { ...args, idempotencyKey: randomUUID() } : args, who, what: what.trim(), at: now };
  }
  const preview = Preview.safeParse(await read(app, tool, args));
  if (!preview.success) throw new Refused(tool, ""); // not a preview: never treat it as one
  const p = preview.data;
  // The kind of call ERIX will place must be the one that is read back: a sales call is never placed as another kind.
  if (kind === "call" && p.purpose !== args.purpose) throw new Refused(tool, "");
  if (kind === "call" && p.callingHoursOpen === false) return { closed: p.to.name };
  return { tool, kind, args, confirmToken: p.confirmToken, who: p.to.name, what: (kind === "call" ? p.goal : p.message) ?? "", at: now };
}

/** Step 2, after the owner's yes: the same arguments again, with ERIX's token. Throws unless ERIX says it is done. */
export async function carryOut(app: Connector, p: Pending): Promise<{ what: string; callId?: string }> {
  const data = await read(app, p.tool, p.confirmToken ? { ...p.args, confirmToken: p.confirmToken } : p.args);
  if (data.status !== DONE[p.kind]) throw new Refused(p.tool, "");
  const stage = (data.stage as { name?: unknown } | undefined)?.name;
  return {
    what: p.kind === "stage" && typeof stage === "string" ? stage : p.what,
    callId: p.kind === "call" && typeof data.callId === "string" ? data.callId : undefined,
  };
}
