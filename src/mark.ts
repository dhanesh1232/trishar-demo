// Mark: what Trishar reads from ERIX. Reading changes nothing, so it runs without asking.
// Every answer from ERIX is checked for shape here before the rest of Trishar uses it.
import { z } from "zod";
import type { Connector } from "./connectors/base.ts";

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
