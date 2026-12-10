// Connect ERIX through the server's own routes, against the stand-in ERIX: the card's state,
// the browser's way back, and the rule that ERIX is used only on the computer running Trishar.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { startApp } from "./app.ts";
import { ownerConnects, startFakeErix, type FakeErix } from "./fake-erix.ts";
import { startFake, type Fake } from "./fake-upstream.ts";

let fake: Fake;
let erix: FakeErix;
let app: Awaited<ReturnType<typeof startApp>>;
const sid = () => randomBytes(16).toString("hex");
const TUNNEL = { "cf-connecting-ip": "203.0.113.9" }; // what a request through cloudflared carries

const card = async (url = app.url, headers: Record<string, string> = {}) => (await fetch(`${url}/api/connections/erix`, { headers })).json();
// The card as a visitor sees it who reached the server under another name (fetch cannot set Host).
const cardAs = (host: string) =>
  new Promise<object>((resolve, reject) => {
    request({ host: "127.0.0.1", port: new URL(app.url).port, path: "/api/connections/erix", headers: { host } }, (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve(JSON.parse(body)));
    })
      .on("error", reject)
      .end();
  });
const press = (action: "connect" | "disconnect", url = app.url, headers: Record<string, string> = { "x-session": sid() }) =>
  fetch(`${url}/api/connections/erix/${action}`, { method: "POST", headers });
const connect = ownerConnects;

before(async () => {
  fake = await startFake();
  erix = await startFakeErix();
  app = await startApp(fake.url, { ERIX_API_BASE: erix.url, ERIX_CONNECT_UI: "http://localhost:3100" });
});
after(async () => {
  await app?.stop();
  await erix?.close();
  await fake?.close();
});
beforeEach(async () => {
  erix.scopes = new Set(["crm:read", "crm:write", "whatsapp:send", "voice:call"]);
  erix.mode = { token: "ok", mcp: "ok" };
  await press("disconnect");
});

test("Connect ERIX: not connected, then the workspace and permissions, then disconnected again", async () => {
  assert.deepEqual(await card(), { success: true, available: true, state: "disconnected" });

  const started = await press("connect");
  const { url } = await started.json();
  const q = new URL(url).searchParams;
  assert.equal(new URL(url).origin, "http://localhost:3100");
  assert.equal(q.get("redirect_uri"), `http://127.0.0.1:${new URL(app.url).port}/erix/callback`, "a loopback address on Trishar's own port");

  const back = await fetch(erix.answer(url));
  assert.equal(back.status, 200);
  assert.equal(back.headers.get("cache-control"), "no-store");
  assert.match(await back.text(), /ERIX connected/);

  erix.scopes.delete("voice:call"); // the owner switches calls off in ERIX: the card follows
  const now = await card();
  assert.deepEqual(
    { ...now, limits: undefined },
    { success: true, available: true, state: "connected", workspace: "Test Homes", actingAs: "Owner A", permissions: { enabled: ["crm:read", "crm:write", "whatsapp:send"], notEnabled: ["voice:call"] }, limits: undefined },
  );
  assert.equal(now.limits.whatsappPerDay, 20);
  assert.equal(existsSync(join(app.store, ".trishar", "connections", "erix.json")), true);

  assert.equal((await press("disconnect")).status, 200);
  assert.equal((await card()).state, "disconnected");
  assert.equal(existsSync(join(app.store, ".trishar", "connections", "erix.json")), false);
});

test("no token, code or state ever reaches the browser or the logs", async () => {
  const pages = [await (await press("connect")).text()];
  const { url } = JSON.parse(pages[0]);
  const back = erix.answer(url);
  pages.push(await (await fetch(back)).text(), JSON.stringify(await card()), await (await fetch(`${app.url}/`)).text());
  const code = new URL(back).searchParams.get("code")!;
  for (const text of [...pages.slice(1), app.logs()]) {
    assert.doesNotMatch(text, /erixmcp_/);
    assert.equal(text.includes(new URL(url).searchParams.get("state")!), false);
    assert.equal(text.includes(code), false);
  }
});

test("Deny, a forged answer and a second use connect nothing, and say what to do", async () => {
  const denied = await connect(app.url, erix, "deny");
  assert.equal(denied.status, 400);
  assert.match(await denied.text(), /You pressed Deny in ERIX/);

  const { url } = await (await press("connect")).json();
  const forged = new URL(erix.answer(url));
  forged.searchParams.set("state", "x".repeat(43));
  assert.equal((await fetch(forged)).status, 400);
  assert.equal((await card()).state, "disconnected");

  const real = erix.answer(url);
  assert.equal((await fetch(real)).status, 200, "the real answer still works after a forged one");
  assert.equal((await fetch(real)).status, 400, "and only once");
  assert.equal((await card()).state, "connected");
});

test("the owner disconnects Trishar inside ERIX: the card says Reconnect needed", async () => {
  await connect(app.url, erix);
  erix.revoke();
  assert.equal((await card()).state, "reconnect");
  await connect(app.url, erix);
  assert.equal((await card()).state, "connected");
  erix.mode.mcp = "500";
  assert.deepEqual(await card(), { success: true, available: true, state: "connected", unreachable: true });
});

test("laptop only: through a tunnel there is no ERIX card, no connect, no disconnect and no way back", async () => {
  await connect(app.url, erix);
  assert.deepEqual(await card(app.url, TUNNEL), { success: true, available: false, state: "disconnected" });
  assert.deepEqual(await card(app.url, { "x-forwarded-for": "203.0.113.9" }), { success: true, available: false, state: "disconnected" });
  assert.deepEqual(await cardAs("trishar.example.com"), { success: true, available: false, state: "disconnected" });
  assert.equal(((await cardAs(`127.0.0.1:${new URL(app.url).port}`)) as { available: boolean }).available, true);
  for (const action of ["connect", "disconnect"] as const) {
    const res = await press(action, app.url, { "x-session": sid(), ...TUNNEL });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, "LOCAL_ONLY");
  }
  assert.equal((await card()).state, "connected", "the tunnel visitor could not end the connection");

  const { url } = await (await press("connect")).json();
  const viaTunnel = await fetch(erix.answer(url), { headers: TUNNEL });
  assert.equal(viaTunnel.status, 403);
  assert.equal((await fetch(erix.answer(url))).status, 200, "the same answer from this machine is accepted");
});

test("connect and disconnect need the page's session header", async () => {
  for (const action of ["connect", "disconnect"] as const) {
    const res = await press(action, app.url, {});
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, "BAD_SESSION");
  }
});

test("TRISHAR_ERIX_REMOTE=true opens ERIX to a tunnel and says so at start; the way back stays local", async () => {
  const open = await startApp(fake.url, { ERIX_API_BASE: erix.url, ERIX_CONNECT_UI: "http://localhost:3100", TRISHAR_ERIX_REMOTE: "true" });
  try {
    assert.match(open.logs(), /TRISHAR_ERIX_REMOTE=true/);
    assert.equal((await card(open.url, TUNNEL)).available, true);
    const { url } = await (await press("connect", open.url, { "x-session": sid(), ...TUNNEL })).json();
    assert.equal((await fetch(erix.answer(url), { headers: TUNNEL })).status, 403);
    assert.equal((await fetch(erix.answer(url))).status, 200);
    assert.equal((await card(open.url, TUNNEL)).state, "connected");
  } finally {
    await open.stop();
  }
  assert.doesNotMatch(app.logs(), /TRISHAR_ERIX_REMOTE/, "no warning when the switch is off");
  for (const value of ["1", "TRUE", "yes"]) {
    const shut = await startApp(fake.url, { TRISHAR_ERIX_REMOTE: value }, false);
    assert.equal((await card(shut.url, TUNNEL)).available, false, `only "true" opens it, not "${value}"`);
    await shut.stop();
  }
});
