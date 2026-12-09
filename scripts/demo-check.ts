// One look before a demo. Asks the running Trishar server, which holds the keys and the ERIX
// connection, so this script needs neither.
//   npm run demo-check             reads only
//   npm run demo-check -- --live   also reads leads and asks ERIX for a WhatsApp preview,
//                                  which is never confirmed: nothing is sent
// PORT picks the server (default 3000). Exits 1 when something a demo needs is missing.
import { randomBytes } from "node:crypto";

const port = process.env.PORT || "3000";
const live = process.argv.includes("--live");
const stop = (text: string): never => {
  console.log(`FAIL  ${text}`);
  process.exit(1);
};

console.log("Trishar demo check\n");
let res: Response;
try {
  res = await fetch(`http://127.0.0.1:${port}/api/demo-check${live ? "?live=1" : ""}`, {
    method: "POST",
    headers: { "x-session": randomBytes(16).toString("hex") },
    signal: AbortSignal.timeout(45_000),
  });
} catch {
  stop(`Trishar is not answering on port ${port}. Start it with: npm start`);
}
if (res!.status === 404) stop("This Trishar runs older code, without the demo check. Stop it and start it again.");
const body = (await res!.json().catch(() => null)) as { success?: boolean; error?: string; checks?: { what: string; ok: boolean | null; detail: string }[] } | null;
if (!body?.success || !body.checks) stop(body?.error ?? `Trishar answered ${res!.status}.`);

console.log(`  OK   ${"Trishar server".padEnd(16)} ready on http://127.0.0.1:${port}`);
for (const c of body!.checks!) console.log(`${c.ok === null ? "  --  " : c.ok ? "  OK  " : "FAIL  "} ${c.what.padEnd(16)} ${c.detail}`);
const failed = body!.checks!.filter((c) => c.ok === false).length;
console.log(failed ? `\n${failed} problem${failed === 1 ? "" : "s"} to fix before the demo.` : "\nReady.");
process.exit(failed ? 1 : 0);
