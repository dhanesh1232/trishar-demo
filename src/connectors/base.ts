// One connected app. Trishar reaches every outside app through this shape, so another app
// is one more file in this folder and nothing else changes.

export type ToolInfo = { name: string; description: string; inputSchema: Record<string, unknown> };
/** `text` is the app's own sentence (a refusal says why); `data` is the structured answer. */
export type ToolResult = { isError: boolean; text: string; data: Record<string, unknown> | null };
export type ConnectionState = "disconnected" | "connected" | "reconnect";

export interface Connector {
  readonly id: string;
  /** The app's name as the owner says it, and the ways speech-to-text is known to write it. */
  readonly name: string;
  readonly heardAs: readonly string[];
  /** Starts sign-in and returns the address to open in the owner's browser. */
  connect(redirectUri: string): string;
  status(): ConnectionState;
  /** The tools the owner allows right now. Ask again each turn: the list can change. */
  tools(): Promise<ToolInfo[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  disconnect(): void;
}

/** The connection is gone: the owner must connect again. */
export class ReconnectError extends Error {}

/** The app did not answer (status 0) or answered an HTTP error that is not about sign-in. */
export class AppError extends Error {
  status: number;
  retryAfter: number; // seconds, from a 429
  constructor(status: number, retryAfter = 0) {
    super(`app answered ${status || "nothing"}`);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

/** The app said no to one tool call. `sentence` is its own wording, for the owner: never branch on it. */
export class Refused extends Error {
  tool: string;
  sentence: string;
  constructor(tool: string, sentence: string) {
    super(`${tool} refused`);
    this.tool = tool;
    this.sentence = sentence;
  }
}
