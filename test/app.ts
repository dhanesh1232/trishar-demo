// Starts the real server on a free port against the fake upstream, and keeps its logs.
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const KEYS = { sarvam: "test-sarvam-key-7c41", anthropic: "test-anthropic-key-93be" };

// Waits until the server reports ready (warm-up done) unless `waitReady` is false.
export async function startApp(upstream: string, env: Record<string, string> = {}, waitReady = true) {
  const store = mkdtempSync(join(tmpdir(), "trishar-"));
  const child = spawn(process.execPath, ["src/server.ts"], {
    env: {
      PATH: process.env.PATH ?? "",
      PORT: "0",
      STORE_DIR: store,
      HOME: store, // the ERIX token file lives under the home folder: tests never see a real one
      SARVAM_API_KEY: KEYS.sarvam,
      SARVAM_BASE_URL: upstream,
      ANTHROPIC_API_KEY: KEYS.anthropic,
      ANTHROPIC_BASE_URL: upstream,
      TURNS_PER_MINUTE: "1000",
      CLAUDE_DOWN_MS: "0", // each test sets the fake's Claude itself; a test of the down window starts its own app
      ...env,
    },
  });
  let logs = "";
  const url = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`server did not start:\n${logs}`)), 10_000);
    const read = (d: Buffer) => {
      logs += d;
      const m = /Trishar on (http:\/\/localhost:\d+)/.exec(logs);
      if (m) (clearTimeout(timer), resolve(m[1]));
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
  });
  for (let i = 0; waitReady && i < 100; i++) {
    if ((await fetch(`${url}/api/health`)).ok) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    url,
    store,
    logs: () => logs,
    stop: () => new Promise<void>((r) => (child.once("exit", () => r()), child.kill())),
  };
}
