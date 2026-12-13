// A stand-in for Sarvam and Claude, so failure cases can be tested without keys or cost.
// Each service can answer, fail with HTTP 500, hang, or (speech-to-text) hear nothing.
import { createServer, type IncomingMessage } from "node:http";
import { rules } from "../src/core/intent.ts";

// drop-once: the next call loses its connection, then all is well. hang-once: the next call never answers, then all is well.
export type Mode = "ok" | "500" | "hang" | "empty" | "drop-once" | "hang-once";
/** One step of "Claude" in an ERIX turn: call a tool, or say the reply. */
export type Step = { tool: string; args?: Record<string, unknown> } | { text: string };
export type Fake = {
  url: string;
  mode: { stt: Mode; tts: Mode; claude: Mode; cartesia: Mode; eleven: Mode; transcript: string };
  audio?: Buffer; // real MP3 for browser tests; without it, filler bytes
  calls: { stt: number; tts: number; claude: number; cartesia: number; eleven: number };
  backup: { path: string; headers: Record<string, unknown>; body: Record<string, unknown> }[]; // each call to a backup voice (Cartesia, ElevenLabs)
  warms: number; // free HEAD requests that keep the line open
  script: Step[]; // the next ERIX steps, in order; after them it says "Okay."
  asked: { tools: string[]; last: string }[]; // each ERIX step: the tools it was offered and the newest message it got
  explain: { kind: "daily_limit" | "reply_window" | "sales_consent" | "other"; telugu: string }; // its reading of a refusal sentence
  reads: Record<string, "confirm" | "cancel" | "unknown">; // its reading of a phrase the keyword rules do not know (another language), by the phrase
  telugu: Record<string, string>; // lead names as "Claude" writes them in Telugu script
  spoken: string[]; // every text the voice was asked to say
  languages: string[]; // the language_code of each Sarvam voice call
  room: Record<string, number>; // max_tokens of the newest "Claude" call, by the first words of its system prompt
  close: () => Promise<void>;
};

const body = (req: IncomingMessage) =>
  new Promise<Buffer>((resolve) => {
    const parts: Buffer[] = [];
    req.on("data", (d) => parts.push(d));
    req.on("end", () => resolve(Buffer.concat(parts)));
  });

export async function startFake(): Promise<Fake> {
  const fake = {
    mode: { stt: "ok", tts: "ok", claude: "ok", cartesia: "ok", eleven: "ok", transcript: "Which customers have pending follow-ups?" },
    calls: { stt: 0, tts: 0, claude: 0, cartesia: 0, eleven: 0 },
    backup: [],
    warms: 0,
    script: [],
    asked: [],
    explain: { kind: "other", telugu: "ERIX ఇది చేయలేదు." },
    reads: {},
    telugu: { "Ravi Kumar": "రవి కుమార్", "Asha Rao": "ఆశా రావు", "Imran Shaikh": "ఇమ్రాన్ షేక్" },
    spoken: [],
    languages: [],
    room: {},
  } as unknown as Fake;
  const server = createServer(async (req, res) => {
    const raw = await body(req);
    if (req.method === "HEAD") return fake.warms++, void res.writeHead(200).end();
    const url = req.url ?? "";
    const service = url.startsWith("/speech-to-text")
      ? "stt"
      : url.startsWith("/text-to-speech")
        ? "tts"
        : url.startsWith("/tts/bytes")
          ? "cartesia"
          : url.startsWith("/v1/text-to-speech/")
            ? "eleven"
            : "claude";
    fake.calls[service]++;
    if (service === "cartesia" || service === "eleven") fake.backup.push({ path: url, headers: req.headers, body: JSON.parse(raw.toString("utf8")) });
    const mode = fake.mode[service];
    if (mode === "hang") return; // never answers; the caller's timeout must fire
    if (mode === "hang-once") return void (fake.mode[service] = "ok");
    if (mode === "drop-once") return (fake.mode[service] = "ok"), void req.socket.destroy();
    if (mode === "500") return res.writeHead(500, { "content-type": "application/json" }).end('{"error":{"message":"Ramesh upstream boom"}}');
    if (service === "stt") {
      // A clip whose bytes start with "say:" is heard as the rest of it.
      const said = /say:([^\r\n]*)/.exec(raw.toString("utf8"))?.[1]?.trim();
      const transcript = mode === "empty" ? "" : (said ?? fake.mode.transcript);
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ transcript, language_code: "te-IN" }));
    }
    if (service === "tts" || service === "cartesia" || service === "eleven") {
      const asked = JSON.parse(raw.toString("utf8"));
      fake.spoken.push(String(asked.text ?? asked.transcript ?? ""));
      if (service === "tts") fake.languages.push(String(asked.language_code));
      res.writeHead(200, { "content-type": "audio/mpeg" });
      if (fake.audio) return res.end(fake.audio);
      for (let i = 0; i < 4; i++) {
        res.write(Buffer.alloc(4096, i + 1));
        await new Promise((r) => setTimeout(r, 30));
      }
      return res.end();
    }
    const asked = JSON.parse(raw.toString("utf8"));
    fake.room[String(asked.system).slice(0, 24)] = asked.max_tokens;
    const reply = (content: object[], stop = "end_turn") =>
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          id: "msg_fake", type: "message", role: "assistant", model: "claude-haiku-5-5",
          content, stop_reason: stop, stop_sequence: null, usage: { input_tokens: 400, output_tokens: 40 },
        }),
      );
    // An ERIX turn (it comes with tools): follow the script.
    if (asked.tools) {
      const newest = asked.messages.at(-1).content;
      fake.asked.push({
        tools: asked.tools.map((t: { name: string }) => t.name),
        last: typeof newest === "string" ? newest : newest.map((b: { content?: string }) => b.content ?? "").join("\n"),
      });
      const step = fake.script.shift() ?? { text: "Okay." };
      return "text" in step
        ? reply([{ type: "text", text: step.text }])
        : reply([{ type: "tool_use", id: `toolu_${fake.asked.length}`, name: step.tool, input: step.args ?? {} }], "tool_use");
    }
    // Lead names to write in Telugu script.
    if (String(asked.system).startsWith("You get a JSON list of people's names"))
      return reply([{ type: "text", text: JSON.stringify({ names: (JSON.parse(asked.messages[0].content) as string[]).map((latin) => ({ latin, telugu: fake.telugu[latin] ?? "" })) }) }]);
    // A refusal sentence from ERIX to read.
    if (String(asked.system).startsWith("You get one sentence from ERIX")) return reply([{ type: "text", text: JSON.stringify(fake.explain) }]);
    // An intent: read the message out of the prompt and answer with the keyword rules, or as scripted in `reads`.
    const text = /"""([\s\S]*)"""/.exec(asked.messages[0].content)?.[1] ?? "";
    const read = fake.reads[text.trim()];
    reply([{ type: "text", text: JSON.stringify({ ...rules(text, new Date()), ...(read ? { intent: read } : {}) }) }]);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  fake.url = `http://127.0.0.1:${port}`;
  fake.close = () => new Promise((r) => (server.closeAllConnections(), server.close(() => r())));
  return fake;
}
