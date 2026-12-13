// ERIX, connected the way ECOD/docs/trishar-mcp/CONTRACT.md says: the owner approves Trishar
// in the browser (OAuth 2.1, authorization code with PKCE S256, public client), and Trishar
// then calls ERIX's MCP server as that member. Tokens stay in one file only the owner can
// read. Nothing here writes a token, a code or a verifier to a log.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { AppError, ReconnectError, type ConnectionState, type Connector, type ToolInfo, type ToolResult } from "./base.ts";

const CLIENT_ID = "trishar";
const SIGN_IN_MS = 10 * 60_000; // ERIX gives the owner 10 minutes on its approval page
const EARLY_MS = 60_000; // refresh a minute before the access token runs out
const CALL_MS = 15_000;

type Tokens = { accessToken: string; refreshToken: string; expiresAt: number; scope: string };
type Saved = (Tokens & { connectedAt: string }) | { reconnect: true };
export type ErixOptions = { apiBase?: string; connectUi?: string; file?: string; now?: () => number };

/** Why a sign-in did not finish. `message` is safe to show the owner. */
export class ConnectError extends Error {
  code: "expired" | "state" | "issuer" | "denied" | "refused" | "exchange";
  constructor(code: ConnectError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

export const challengeOf = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const trim = (url: string) => url.replace(/\/+$/, "");

export class ErixConnector implements Connector {
  readonly id = "erix";
  readonly name = "ERIX";
  // What Sarvam wrote for a spoken "ERIX" in the owner's own sessions (activity record, 11 Dec 2026), and its Telugu forms.
  // "Erik" and its forms too: the hosted site heard ERIX that way (13 Dec 2026).
  readonly heardAs = ["Eric", "Eric's", "Erics", "Erik", "Erik's", "Eriks", "ERAX", "E-R-I-X", "E-R-A-X", "ఎరిక్స్", "ఈరిక్స్", "ఎరిక్"];
  readonly apiBase: string; // also the issuer ERIX names on its way back
  readonly connectUi: string;
  private file: string;
  private now: () => number;
  private saved: Saved | null;
  private pending: { state: string; verifier: string; redirectUri: string; at: number } | null = null;
  private refreshing: Promise<string> | null = null;
  private session: { token: string; client: Client } | null = null;
  private retryAfter = 0;

  constructor(o: ErixOptions = {}) {
    this.apiBase = trim(o.apiBase || "https://api.ecodrix.com");
    // The approval page is on the console host; ERIX's own host for it (mcp.ecodrix.com) comes after the finale.
    this.connectUi = trim(o.connectUi || "https://console.ecodrix.com");
    this.file = o.file ?? join(homedir(), ".trishar", "connections", "erix.json");
    this.now = o.now ?? Date.now;
    this.saved = this.read();
  }

  status(): ConnectionState {
    return !this.saved ? "disconnected" : "reconnect" in this.saved ? "reconnect" : "connected";
  }

  /** When the access token runs out and when the owner connected; null when not connected. */
  info(): { expiresAt: number; connectedAt: string } | null {
    const s = this.saved;
    return s && !("reconnect" in s) ? { expiresAt: s.expiresAt, connectedAt: s.connectedAt } : null;
  }

  connect(redirectUri: string): string {
    const verifier = randomBytes(32).toString("base64url"); // 43 characters
    const state = randomBytes(32).toString("base64url");
    this.pending = { state, verifier, redirectUri, at: this.now() };
    const url = new URL(`${this.connectUi}/authorize`);
    // No scope: ERIX then offers all four permissions and the owner switches each on or off.
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: CLIENT_ID,
      redirect_uri: redirectUri,
      code_challenge: challengeOf(verifier),
      code_challenge_method: "S256",
      state,
    }).toString();
    return url.toString();
  }

  /** The browser is back from ERIX with these query values. Throws ConnectError, or AppError when ERIX is down. */
  async finish(query: URLSearchParams): Promise<void> {
    const p = this.pending;
    if (!p || this.now() - p.at > SIGN_IN_MS) {
      this.pending = null;
      throw new ConnectError("expired", "This sign-in has expired. Press Connect ERIX again.");
    }
    // A wrong state is not ours: the sign-in we started stays open for the real answer.
    if (!same(query.get("state") ?? "", p.state)) throw new ConnectError("state", "This answer does not belong to the sign-in Trishar started. Press Connect ERIX again.");
    this.pending = null; // from here the state has been used: it never works twice
    if (query.get("iss") !== this.apiBase) throw new ConnectError("issuer", "The answer came from a different address than ERIX_API_BASE. Nothing was connected.");
    const error = query.get("error");
    if (error === "access_denied") throw new ConnectError("denied", "You pressed Deny in ERIX, so nothing was connected.");
    const code = query.get("code");
    if (error || !code) throw new ConnectError("refused", "ERIX did not approve the connection. Press Connect ERIX to try again.");
    let tokens: Tokens;
    try {
      tokens = await this.token({ grant_type: "authorization_code", code, code_verifier: p.verifier, redirect_uri: p.redirectUri });
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new ConnectError("exchange", "ERIX did not accept the sign-in code. Press Connect ERIX to try again.");
    }
    this.drop();
    this.write({ ...tokens, connectedAt: new Date(this.now()).toISOString() });
  }

  /** Forgets the connection on this machine. The owner can also remove Trishar in ERIX: Settings, Connected apps. */
  disconnect(): void {
    this.pending = null;
    this.drop();
    this.saved = null;
    rmSync(this.file, { force: true });
  }

  async tools(): Promise<ToolInfo[]> {
    try {
      return await this.run(async (client) =>
        (await client.listTools(undefined, { timeout: CALL_MS })).tools.map((t) => ({
          name: t.name,
          description: t.description ?? "",
          inputSchema: t.inputSchema as Record<string, unknown>,
        })),
      );
    } catch (err) {
      if (err instanceof McpError) throw new AppError(0);
      throw err;
    }
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    try {
      return await this.run(async (client) => {
        const r = await client.callTool({ name, arguments: args }, undefined, { timeout: CALL_MS });
        const first = Array.isArray(r.content) ? r.content[0] : undefined;
        return {
          isError: Boolean(r.isError),
          text: first?.type === "text" ? String(first.text) : "",
          data: (r.structuredContent as Record<string, unknown> | undefined) ?? null,
        };
      });
    } catch (err) {
      // ERIX answered, but with a protocol error (a tool that is not there, input it cannot
      // read): a refusal like any other, with no sentence of its own.
      if (err instanceof McpError) return { isError: true, text: "", data: null };
      throw err;
    }
  }

  // One call to ERIX. A 401 gets one refresh and one more try; a second 401 means the
  // connection is gone. Only the HTTP status decides, never the wording of an answer.
  private async run<T>(work: (client: Client) => Promise<T>): Promise<T> {
    let token = await this.access();
    for (let retried = false; ; retried = true) {
      try {
        return await work(await this.mcp(token));
      } catch (err) {
        const status = err instanceof StreamableHTTPError ? (err.code ?? 0) : null;
        if (status === 401) {
          this.drop();
          if (retried) {
            this.write({ reconnect: true });
            throw new ReconnectError();
          }
          token = await this.renew(token);
          continue;
        }
        if (status !== null) throw new AppError(status, status === 429 ? this.retryAfter : 0);
        // A protocol error is ERIX answering; a timeout or a dead line is ERIX not answering.
        const answered = err instanceof McpError && err.code !== ErrorCode.RequestTimeout && err.code !== ErrorCode.ConnectionClosed;
        if (answered || err instanceof ReconnectError || err instanceof AppError) throw err;
        this.drop();
        throw new AppError(0);
      }
    }
  }

  private async mcp(token: string): Promise<Client> {
    if (this.session?.token === token) return this.session.client;
    this.drop();
    const transport = new StreamableHTTPClientTransport(new URL(`${this.apiBase}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
      fetch: async (url, init) => {
        const res = await fetch(url, init);
        this.retryAfter = Number(res.headers.get("retry-after")) || 0;
        return res;
      },
    });
    const client = new Client({ name: "trishar", version: "1.0.0" });
    await client.connect(transport, { timeout: CALL_MS });
    this.session = { token, client };
    return client;
  }

  private drop(): void {
    void this.session?.client.close().catch(() => {});
    this.session = null;
  }

  private async access(): Promise<string> {
    const s = this.saved;
    if (!s || "reconnect" in s) throw new ReconnectError();
    return s.expiresAt - EARLY_MS > this.now() ? s.accessToken : this.refresh();
  }

  /** A new token after `used` was refused; if another call already refreshed, that one. */
  private async renew(used: string): Promise<string> {
    const s = this.saved;
    return s && !("reconnect" in s) && s.accessToken !== used ? s.accessToken : this.refresh();
  }

  // One refresh at a time: ERIX ends the old pair the moment it issues a new one.
  private refresh(): Promise<string> {
    this.refreshing ??= (async () => {
      const s = this.saved;
      if (!s || "reconnect" in s) throw new ReconnectError();
      try {
        const tokens = await this.token({ grant_type: "refresh_token", refresh_token: s.refreshToken });
        this.write({ ...tokens, connectedAt: s.connectedAt }); // stored before it is used
        return tokens.accessToken;
      } catch (err) {
        if (err instanceof AppError) throw err; // ERIX is down or busy: the connection itself may still be good
        this.write({ reconnect: true });
        throw new ReconnectError();
      }
    })().finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  // The token endpoint. Throws AppError when ERIX is down or busy, a plain Error when it says no.
  private async token(form: Record<string, string>): Promise<Tokens> {
    let res: Response;
    try {
      res = await fetch(`${this.apiBase}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: CLIENT_ID, ...form }),
        signal: AbortSignal.timeout(CALL_MS),
      });
    } catch {
      throw new AppError(0);
    }
    if (res.status === 429 || res.status >= 500) throw new AppError(res.status);
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok || typeof body.access_token !== "string" || typeof body.refresh_token !== "string") throw new Error("token refused");
    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token,
      expiresAt: this.now() + (Number(body.expires_in) || 3600) * 1000,
      scope: typeof body.scope === "string" ? body.scope : "",
    };
  }

  private read(): Saved | null {
    try {
      const s = JSON.parse(readFileSync(this.file, "utf8"));
      return typeof s?.accessToken === "string" && typeof s?.refreshToken === "string" && typeof s?.expiresAt === "number" ? s : { reconnect: true };
    } catch (err) {
      return (err as { code?: string }).code === "ENOENT" ? null : { reconnect: true };
    }
  }

  // Temp file then rename, so a crash never leaves half a token pair; 600 so only the owner reads it.
  private write(saved: Saved): void {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(saved), { mode: 0o600 });
    chmodSync(`${this.file}.tmp`, 0o600);
    renameSync(`${this.file}.tmp`, this.file);
    this.saved = saved;
  }
}
