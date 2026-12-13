// Screenshots of the main states at phone and desktop width, against the fake Sarvam and
// Claude (no keys, no cost): empty, listening, plan (read-back) and done.
//   node scripts/screens.ts shots/after
// Needs ffmpeg and a Chromium (see browser-check.ts).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { startApp } from "../test/app.ts";
import { startFake } from "../test/fake-upstream.ts";

const out = process.argv[2] ?? "shots/after";
mkdirSync(out, { recursive: true });
const tmp = mkdtempSync(join(tmpdir(), "trishar-shots-"));
const ff = (args: string[], name: string) => (execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...args, join(tmp, name)]), join(tmp, name));
// A steady voice-like tone, so the mic keeps listening for the shot.
const talk = ff(["-f", "lavfi", "-i", "aevalsrc=0.3*sin(2*PI*(250+60*sin(2*PI*4*t))*t):s=48000:d=30", "-af", "adelay=400"], "talk.wav");
const quiet = readFileSync(ff(["-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono", "-t", "0.4"], "quiet.mp3"));

const fake = await startFake();
fake.audio = quiet;
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", `--use-file-for-fake-audio-capture=${talk}`],
});

const settle = (page: Page) =>
  page.waitForFunction(() => !document.querySelector("#log .wait") && !document.querySelector("#mic[aria-pressed=true]") && !document.querySelector("#send:disabled"), null, { timeout: 15_000 });
async function type(page: Page, text: string) {
  if (!(await page.locator("#text").isVisible())) await page.click("#type"); // phone layout keeps the text box folded
  await page.fill("#text", text);
  await page.press("#text", "Enter");
  await settle(page);
  await page.waitForTimeout(700); // the short silent reply finishes playing
}

for (const [width, height, scale] of [[375, 812, 2], [1440, 900, 1]] as const) {
  const app = await startApp(fake.url); // a fresh store per width: no reminders yet
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale });
  await context.grantPermissions(["microphone"], { origin: app.url });
  const page = await context.newPage();
  await page.goto(app.url);
  await page.waitForFunction(() => !document.querySelector("#mic")?.hasAttribute("hidden"));
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${out}/${width}-1-empty.png` });

  await page.click("#mic");
  await page.waitForSelector("#mic[aria-pressed=true]");
  await page.waitForTimeout(1600);
  await page.screenshot({ path: `${out}/${width}-2-listening.png` });
  await page.click("#mic"); // stop: the fake hears "Which customers have pending follow-ups?"
  await settle(page);
  await page.waitForTimeout(700);

  await type(page, "Set reminder for them tomorrow at 10 am"); // saved at once, with an Undo
  await page.screenshot({ path: `${out}/${width}-3-saved.png` });
  await type(page, "undo");
  await page.screenshot({ path: `${out}/${width}-4-undone.png` });
  if (width === 375 && (await page.locator("#lists").isVisible())) {
    await page.click("#lists");
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${out}/${width}-5-sheet.png` });
  }
  await context.close();
  await app.stop();
}

await browser.close();
await fake.close();
console.log(`wrote screenshots to ${out}`);
