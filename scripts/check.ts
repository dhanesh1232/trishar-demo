// Shared by the eval scripts: the utterance list and the intent check.
import { readFileSync } from "node:fs";
import { istDate, type Intent, type Lang } from "../src/flow.ts";

export type Utterance = {
  id: string;
  kind: string;
  text: string;
  say?: string; // how a person says it, in Telugu script, when `text` is romanised
  awaiting?: boolean;
  expect: { intent: Intent["intent"]; day?: number; time?: string; lang: Lang };
};

export const load = (file: string): Utterance[] => JSON.parse(readFileSync(file, "utf8"));

export function checkIntent(u: Utterance, got: Intent, now: Date): string[] {
  const bad: string[] = [];
  if (got.intent !== u.expect.intent) bad.push(`intent ${got.intent}`);
  if (got.lang !== u.expect.lang) bad.push(`lang ${got.lang}`);
  if (u.expect.day !== undefined && got.date !== istDate(now, u.expect.day)) bad.push(`date ${got.date}`);
  if (u.expect.time !== undefined && got.time !== u.expect.time) bad.push(`time ${got.time}`);
  return bad;
}

/** Runs `fn` over `items`, `limit` at a time, keeping order. */
export async function pool<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: limit }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}
