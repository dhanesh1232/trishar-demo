// A stand-in for Sarvam and Claude, so failure cases can be tested without keys or cost.
// Each service can answer, fail with HTTP 500, hang, or (speech-to-text) hear nothing.
import { createServer, type IncomingMessage } from "node:http";
import { rules } from "../src/brain.ts";

export type Mode = "ok" | "500" | "hang" | "empty";
export type Fake = {
  url: string;
  mode: { stt: Mode; tts: Mode; claude: Mode; transcript: string };
  audio?: Buffer; // real MP3 for browser tests; without it, filler bytes
  calls: { stt: number; tts: number; claude: number };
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
    mode: { stt: "ok", tts: "ok", claude: "ok", transcript: "Which customers have pending follow-ups?" },
    calls: { stt: 0, tts: 0, claude: 0 },
  } as Fake;
  const server = createServer(async (req, res) => {
    const raw = await body(req);
    const service = req.url?.startsWith("/speech-to-text") ? "stt" : req.url?.startsWith("/text-to-speech") ? "tts" : "claude";
    fake.calls[service]++;
    const mode = fake.mode[service];
    if (mode === "hang") return; // never answers; the caller's timeout must fire
    if (mode === "500") return res.writeHead(500, { "content-type": "application/json" }).end('{"error":{"message":"Ramesh upstream boom"}}');
    if (service === "stt") {
      // A clip whose bytes start with "say:" is heard as the rest of it.
      const said = /say:([^\r\n]*)/.exec(raw.toString("utf8"))?.[1]?.trim();
      const transcript = mode === "empty" ? "" : (said ?? fake.mode.transcript);
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ transcript, language_code: "te-IN" }));
    }
    if (service === "tts") {
      res.writeHead(200, { "content-type": "audio/mpeg" });
      if (fake.audio) return res.end(fake.audio);
      for (let i = 0; i < 4; i++) {
        res.write(Buffer.alloc(4096, i + 1));
        await new Promise((r) => setTimeout(r, 30));
      }
      return res.end();
    }
    // Claude: read the message out of the prompt and answer with the keyword rules.
    const content: string = JSON.parse(raw.toString("utf8")).messages[0].content;
    const text = /"""([\s\S]*)"""/.exec(content)?.[1] ?? "";
    const intent = rules(text, new Date());
    res.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({
        id: "msg_fake", type: "message", role: "assistant", model: "claude-haiku-5-5",
        content: [{ type: "text", text: JSON.stringify(intent) }],
        stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 400, output_tokens: 40 },
      }),
    );
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  fake.url = `http://127.0.0.1:${port}`;
  fake.close = () => new Promise((r) => (server.closeAllConnections(), server.close(() => r())));
  return fake;
}
