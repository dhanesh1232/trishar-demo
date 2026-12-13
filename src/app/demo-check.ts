// One look before a demo, run inside the server (it holds the keys and the ERIX connection):
// is ERIX connected, to which workspace, what Trishar may do there, how long the sign-in
// lasts, and whether the voice and understanding services answer. Nothing here sends,
// calls or changes anything, and no token is part of the result.
import { claudeOn } from "../ai/claude.ts";
import { askClaude } from "../core/intent.ts";
import { AppError, ReconnectError, Refused } from "../connectors/base.ts";
import type { ErixConnector } from "../connectors/erix.ts";
import { knows } from "../core/guard.ts";
import { cost } from "./limits.ts";
import { names, read, whoami } from "../core/mark.ts";
import { SpeechError, synthesize, transcribe, voice, voiceOn } from "../ai/sarvam.ts";
import { propose } from "../core/strike.ts";

/** ok: true passes, false is a problem to fix before the demo, null is information only. */
export type Check = { what: string; ok: boolean | null; detail: string };

const SAY = "నమస్తే, Trishar ready.";
const at = (ms: number, date = false) =>
  new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", ...(date ? { day: "numeric", month: "short" } : { hour: "numeric", minute: "2-digit" }) }).format(new Date(ms));
const why = (err: unknown) =>
  err instanceof ReconnectError
    ? "ERIX ended the connection: press Reconnect ERIX in Trishar"
    : err instanceof AppError
      ? `ERIX did not answer (${err.status ? `HTTP ${err.status}` : "no reply"})`
      : err instanceof Refused
        ? `ERIX said no: ${err.sentence || "no reason given"}`
        : "failed";

/**
 * `live` adds a read of the leads and one WhatsApp preview that is never confirmed.
 * `capped` skips the checks that cost money; `spend` is told what the others cost.
 */
export async function demoCheck(erix: ErixConnector, opts: { live: boolean; capped: boolean; spend: (inr: number) => void }): Promise<Check[]> {
  const checks: Check[] = [];
  const line = (what: string, ok: boolean | null, detail: string) => void checks.push({ what, ok, detail });

  const state = erix.status();
  line("ERIX connected", state === "connected", state === "connected" ? `yes (${erix.apiBase})` : state === "reconnect" ? "reconnect needed: press Reconnect ERIX in Trishar" : "no: press Connect ERIX in Trishar");
  let tools: string[] = [];
  if (state === "connected") {
    try {
      const me = await whoami(erix);
      const listed = (await erix.tools()).map((t) => t.name);
      const short = (names: string[]) => names.map((t) => t.replace("erix_", "")).join(", ");
      tools = listed.filter(knows);
      const others = listed.filter((t) => !knows(t));
      line("Workspace", Boolean(me), me ? `${me.workspace}, as ${me.actingAs}` : "ERIX's answer could not be read");
      line("Enabled tools", tools.length > 0, `${tools.length}: ${short(tools)}`);
      // Listed by ERIX with no code for them in Trishar: Guard never offers them to the model or runs them.
      if (others.length) line("Not used", null, `${others.length} more listed by ERIX, never offered or run by Trishar: ${short(others)}`);
      if (me?.scopes.notEnabled.length) line("Switched off", null, `${me.scopes.notEnabled.join(", ")} (switch on in ERIX settings)`);
      if (me) line("Used today", null, `WhatsApp ${me.limits.whatsappUsedToday}/${me.limits.whatsappPerDay}, calls ${me.limits.callsUsedToday}/${me.limits.callsPerDay}`);
      const info = erix.info();
      // The access token lasts 1 hour and renews by itself; the sign-in lasts 30 days from the last renewal.
      if (info) line("Token expiry", true, `access until ${at(info.expiresAt)} IST, renews by itself; sign-in good until about ${at(info.expiresAt + 30 * 86_400_000, true)}`);
      else line("Token expiry", false, "the connection changed while checking: run again");
    } catch (err) {
      line("ERIX answers", false, why(err));
    }
  }

  if (!voiceOn) line("Voice services", false, "SARVAM_API_KEY is missing: Trishar works by typing only");
  else if (opts.capped) line("Voice services", false, "today's spend limit is reached: text only until midnight");
  else {
    try {
      const t0 = Date.now();
      opts.spend(cost.tts(SAY.length, voice.model) + cost.stt());
      const { res, stop } = await synthesize(SAY, "te");
      const audio = await res.arrayBuffer();
      stop();
      const heard = await transcribe(new Blob([audio], { type: "audio/mpeg" }));
      line("Voice services", audio.byteLength > 0 && Boolean(heard.text), `speech made and heard back as "${heard.text}" in ${Date.now() - t0} ms`);
    } catch (err) {
      line("Voice services", false, `Sarvam did not answer (${err instanceof SpeechError ? err.message : "failed"})`);
    }
  }
  line("Mic and speaker", null, "check in the browser: open Trishar, tap the mic, say a phrase, hear the reply");

  if (!claudeOn) line("Claude", false, "ANTHROPIC_API_KEY is missing: ERIX voice actions need Claude");
  else if (opts.capped) line("Claude", false, "today's spend limit is reached: keyword rules only until midnight");
  else {
    const t0 = Date.now();
    const u = await askClaude("Which customers have pending follow-ups?", new Date(), false);
    if (u.tokens) opts.spend(cost.claude(u.tokens.input, u.tokens.output));
    line("Claude", u.via === "claude", u.via === "claude" ? `answered in ${Date.now() - t0} ms` : "did not answer");
  }
  line("Kirana scan", null, "not built yet (planned, not part of this build)");

  if (opts.live && state !== "connected") line("Live", false, "ERIX is not connected");
  else if (opts.live) {
    try {
      const found = names(await read(erix, "erix_crm_contacts_list", { limit: 5 }));
      const [leadId, name] = Object.entries(found)[0] ?? [];
      line("Live: leads", Boolean(leadId), leadId ? `${Object.keys(found).length} read; first: ${name}` : "this workspace has no leads to test with");
      if (leadId && !tools.includes("erix_connect_whatsapp_send")) line("Live: preview", null, "whatsapp:send is switched off in ERIX, so no preview was asked for");
      else if (leadId) {
        const preview = await propose(erix, "erix_connect_whatsapp_send", { leadId, text: "Trishar live check. This message was not sent." }, "", Date.now());
        if ("closed" in preview) throw new Refused("erix_connect_whatsapp_send", "");
        line("Live: preview", true, `WhatsApp to ${preview.who}: "${preview.what}"`);
        line("Live: cancelled", true, "no confirm was sent, so nothing went out; ERIX drops the preview after 5 minutes");
      }
    } catch (err) {
      line("Live", false, why(err));
    }
  }
  return checks;
}
