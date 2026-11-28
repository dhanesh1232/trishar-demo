// Starts the demo again on the running app: saved reminders cleared, conversations forgotten.
// Works for Docker too, since it asks the app rather than touching files.
//   npm run reset [-- http://localhost:3000]
import { randomBytes } from "node:crypto";

const base = process.argv[2] ?? "http://localhost:3000";
try {
  const res = await fetch(`${base}/api/reset`, { method: "POST", headers: { "x-session": randomBytes(16).toString("hex") } });
  const body = await res.json();
  if (!body.success) throw new Error(body.error);
  console.log(`Demo reset at ${base}: saved reminders cleared.`);
} catch (err) {
  console.error(`Could not reset ${base}: ${(err as Error).message}. Is the app running?`);
  process.exit(1);
}
