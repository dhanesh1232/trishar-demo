// The ERIX connector against the stand-in ERIX: sign-in (PKCE, state, issuer), the token
// file, refresh, a refused token, and what a tool call hands back.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { AppError, ReconnectError } from "../src/connectors/base.ts";
import { challengeOf, ConnectError, ErixConnector } from "../src/connectors/erix.ts";
import { LEADS, startFakeErix, type FakeErix } from "./fake-erix.ts";

const BACK = "http://127.0.0.1:3000/erix/callback";
let erix: FakeErix;
let clock = Date.now();
const fresh = (file = join(mkdtempSync(join(tmpdir(), "trishar-erix-")), "connections", "erix.json")) => ({
  file,
  app: new ErixConnector({ apiBase: erix.url, connectUi: "http://localhost:3100", file, now: () => clock }),
});
const query = (url: string) => new URL(url).searchParams;
async function connected() {
  const made = fresh();
  await made.app.finish(query(erix.answer(made.app.connect(BACK))));
  return made;
}

before(async () => (erix = await startFakeErix()));
after(() => erix.close());
beforeEach(() => {
  clock = Date.now();
  erix.mode = { token: "ok", mcp: "ok" };
  erix.scopes = new Set(["crm:read", "crm:write", "whatsapp:send", "voice:call"]);
  erix.refuse = {};
  erix.calls.length = erix.grants.length = erix.sent.length = 0;
});

test("sign-in: the authorize address carries PKCE S256 and a state, and ERIX accepts the verifier", async () => {
  const { app } = fresh();
  assert.equal(app.status(), "disconnected");
  const url = new URL(app.connect(BACK));
  assert.equal(url.origin + url.pathname, "http://localhost:3100/authorize");
  const q = url.searchParams;
  assert.deepEqual([q.get("response_type"), q.get("client_id"), q.get("redirect_uri"), q.get("code_challenge_method")], ["code", "trishar", BACK, "S256"]);
  assert.match(q.get("code_challenge")!, /^[A-Za-z0-9_-]{43}$/);
  assert.match(q.get("state")!, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(q.get("state"), query(app.connect(BACK)).get("state"), "a new state for every sign-in");
  // The stand-in checks SHA-256(verifier) against the challenge, as ERIX does.
  await app.finish(query(erix.answer(app.connect(BACK))));
  assert.equal(app.status(), "connected");
  assert.equal(challengeOf("abc"), "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0");
});

test("sign-in: a wrong state, a used state, another issuer and a Deny connect nothing", async () => {
  const { app } = fresh();
  const back = erix.answer(app.connect(BACK));
  const forged = query(back);
  forged.set("state", "x".repeat(43));
  await assert.rejects(app.finish(forged), (e: ConnectError) => e.code === "state");
  await app.finish(query(back)); // the real answer still works after a forged one
  await assert.rejects(app.finish(query(back)), (e: ConnectError) => e.code === "expired", "a state never works twice");

  const other = fresh().app;
  const wrongIss = query(erix.answer(other.connect(BACK)));
  wrongIss.set("iss", "https://evil.example");
  await assert.rejects(other.finish(wrongIss), (e: ConnectError) => e.code === "issuer");
  await assert.rejects(other.finish(query(erix.answer(other.connect(BACK), "deny"))), (e: ConnectError) => e.code === "denied");
  assert.equal(other.status(), "disconnected");

  const slow = fresh().app;
  const late = erix.answer(slow.connect(BACK));
  clock += 11 * 60_000;
  await assert.rejects(slow.finish(query(late)), (e: ConnectError) => e.code === "expired");
});

test("tokens live in one file only the owner can read, and are found again after a restart", async () => {
  const { app, file } = await connected();
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.match(readFileSync(file, "utf8"), /erixmcp_at_fake/);
  const again = fresh(file).app;
  assert.equal(again.status(), "connected");
  assert.equal((await again.callTool("erix_whoami", {})).data?.workspace, "Test Homes");
  app.disconnect();
  assert.equal(app.status(), "disconnected");
  assert.equal(fresh(file).app.status(), "disconnected", "the file is gone");
});

test("the tool list follows the permissions that are on right now", async () => {
  const { app } = await connected();
  assert.equal((await app.tools()).length, 11);
  erix.scopes = new Set(["crm:read"]);
  assert.deepEqual((await app.tools()).map((t) => t.name).sort(), ["erix_crm_contacts_get", "erix_crm_contacts_list", "erix_crm_followups_due", "erix_whoami"]);
});

test("a tool call hands back data, or a refusal with ERIX's sentence", async () => {
  const { app } = await connected();
  const list = await app.callTool("erix_crm_contacts_list", { query: "ravi" });
  assert.equal(list.isError, false);
  assert.deepEqual((list.data?.leads as { id: string }[]).map((l) => l.id), [LEADS[0].id]);
  const missing = await app.callTool("erix_crm_contacts_get", { leadId: "nope" });
  assert.deepEqual([missing.isError, missing.data], [true, null]);
  assert.match(missing.text, /Lead not found/);
  erix.scopes = new Set(["crm:read"]);
  assert.equal((await app.callTool("erix_connect_whatsapp_send", { leadId: LEADS[0].id, text: "hi" })).isError, true, "a tool that is switched off is refused");
});

test("an access token about to run out is refreshed first, once, and the new pair is saved", async () => {
  const { app, file } = await connected();
  const first = JSON.parse(readFileSync(file, "utf8"));
  clock += 3600_000; // an hour later
  const [a, b] = await Promise.all([app.callTool("erix_whoami", {}), app.tools()]);
  assert.equal(a.isError, false);
  assert.equal(b.length, 11);
  assert.deepEqual(erix.grants, ["authorization_code", "refresh_token"], "two calls at once share one refresh");
  const second = JSON.parse(readFileSync(file, "utf8"));
  assert.notEqual(second.accessToken, first.accessToken);
  assert.notEqual(second.refreshToken, first.refreshToken);
  assert.equal(second.connectedAt, first.connectedAt);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("401: one refresh and one more try; if that fails too, the connection needs a reconnect", async () => {
  const { app, file } = await connected();
  await app.callTool("erix_whoami", {});
  erix.endAccess(); // ERIX replaced the pair's access token
  assert.equal((await app.callTool("erix_whoami", {})).isError, false);
  assert.deepEqual(erix.grants, ["authorization_code", "refresh_token"]);

  erix.revoke(); // the owner pressed Disconnect in ERIX
  await assert.rejects(app.callTool("erix_whoami", {}), ReconnectError);
  assert.equal(app.status(), "reconnect");
  assert.doesNotMatch(readFileSync(file, "utf8"), /erixmcp_/, "no dead tokens are kept");
  await assert.rejects(app.tools(), ReconnectError);
  assert.equal(fresh(file).app.status(), "reconnect", "still known after a restart");
});

test("a refresh that ERIX refuses marks the connection; ERIX being down does not", async () => {
  const down = await connected();
  clock += 3600_000;
  erix.mode.token = "500";
  await assert.rejects(down.app.tools(), (e: AppError) => e instanceof AppError && e.status === 500);
  assert.equal(down.app.status(), "connected", "a bad moment at ERIX does not end a 30-day connection");
  erix.mode.token = "invalid_grant";
  await assert.rejects(down.app.tools(), ReconnectError);
  assert.equal(down.app.status(), "reconnect");
});

test("ERIX busy or broken: the status and the wait come back, the connection stays", async () => {
  const { app } = await connected();
  erix.mode.mcp = "429";
  await assert.rejects(app.tools(), (e: AppError) => e.status === 429 && e.retryAfter === 7);
  erix.mode.mcp = "500";
  await assert.rejects(app.callTool("erix_whoami", {}), (e: AppError) => e.status === 500);
  erix.mode.mcp = "ok";
  assert.equal(app.status(), "connected");
  assert.equal((await app.callTool("erix_whoami", {})).isError, false);
});
