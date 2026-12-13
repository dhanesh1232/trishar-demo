// Stage checks in a real browser (Chromium) against the fake Sarvam and Claude: the mic cases
// use fake microphone input made with ffmpeg. No keys and no cost. Writes eval/browser.md.
//   npm run test:browser
// Needs ffmpeg and a Chromium: `npx playwright-core install chromium-headless-shell`, or set
// CHROME_PATH to one. Real phones (iOS Safari, Android Chrome) still need a check by hand.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { KEYS, startApp } from "../test/app.ts";
import { startFake } from "../test/fake-upstream.ts";

const tmp = mkdtempSync(join(tmpdir(), "trishar-audio-"));
const ff = (args: string[], out: string) => (execFileSync("ffmpeg", ["-y", "-loglevel", "error", ...args, join(tmp, out)]), join(tmp, out));
const SPEECH = "eval/audio/synth/en1~pooja.mp3";
const audio = {
  speech: ff(["-i", SPEECH, "-af", "adelay=500|500,apad=pad_dur=3", "-ar", "48000", "-ac", "1"], "speech.wav"),
  noisySpeech: ff(["-i", SPEECH, "-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.04:duration=7", "-filter_complex", "[0]adelay=500|500,volume=2[v];[v][1]amix=inputs=2:duration=longest", "-ar", "48000", "-ac", "1"], "noisy-speech.wav"),
  // The same phrase with no quiet lead-in: the owner talks the moment the mic opens.
  speechAtOnce: ff(["-i", SPEECH, "-af", "silenceremove=start_periods=1:start_threshold=-35dB,apad=pad_dur=3", "-ar", "48000", "-ac", "1"], "speech-at-once.wav"),
  silence: ff(["-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-t", "8"], "silence.wav"),
  noise: ff(["-f", "lavfi", "-i", "anoisesrc=color=pink:amplitude=0.04:duration=8", "-ar", "48000"], "noise.wav"),
  // Two minutes of talk without a pause: a warbling tone that never goes quiet.
  long: ff(["-f", "lavfi", "-i", "aevalsrc=0.3*sin(2*PI*(250+60*sin(2*PI*4*t))*t):s=48000:d=120", "-af", "adelay=400"], "long.wav"),
};
const replyMp3 = readFileSync(ff(["-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-ar", "24000"], "reply.mp3"));

const fake = await startFake();
fake.audio = replyMp3;
const app = await startApp(fake.url);
const results: { name: string; ok: boolean; detail: string }[] = [];
const reset = () => Object.assign(fake.mode, { stt: "ok", tts: "ok", claude: "ok", transcript: "Which customers have pending follow-ups?" });

async function open(args: string[] = [], mic = true, init?: () => void): Promise<{ browser: Browser; page: Page; seen: string[] }> {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ["--use-fake-device-for-media-stream", ...args] });
  const context = await browser.newContext({ viewport: { width: 375, height: 812 } });
  if (mic) await context.grantPermissions(["microphone"], { origin: app.url });
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  const seen: string[] = []; // every response body, to look for keys
  page.on("response", async (r) => {
    try {
      seen.push((await r.body()).toString("latin1"));
    } catch { /* bodies of aborted or streamed requests */ }
  });
  await page.goto(app.url);
  await page.waitForFunction(() => document.querySelector("#mic") && !document.querySelector("#mic")!.hasAttribute("hidden"));
  // Record each state line the page shows (Listening, Thinking, Speaking).
  await page.evaluate(() => {
    (window as any).states = [];
    new MutationObserver(() => (window as any).states.push(document.getElementById("state")!.textContent)).observe(document.getElementById("state")!, { childList: true, subtree: true, characterData: true });
    // And each sound that starts playing, with when.
    (window as any).played = [];
    document.getElementById("player")!.addEventListener("playing", (e) => (window as any).played.push({ src: (e.target as HTMLAudioElement).src, at: Date.now() }));
  });
  return { browser, page, seen };
}
const idle = (page: Page, ms = 25_000) => page.waitForFunction(() => !document.querySelector("#log .wait") && !document.querySelector("#mic[aria-pressed=true]"), null, { timeout: ms });
const last = (page: Page, sel: string) => page.locator(sel).last().textContent();
// Tap the mic and wait until it is really listening (the mic permission check is async).
const talk = async (page: Page) => (await page.click("#mic"), await page.waitForSelector("#mic[aria-pressed=true]"));
// Fillers play from memory (blob: URLs, fetched at load) or, before that, from /api/filler.
const isFiller = (src: string) => src.startsWith("blob:") || src.includes("/api/filler/");
async function typeIn(page: Page, text: string) {
  if (!(await page.locator("#text").isVisible())) await page.click("#type");
  await page.fill("#text", text);
  await page.press("#text", "Enter");
}
const alive = async (page: Page) => !(await page.locator("#send").isDisabled()) && !(await page.locator("#text").isDisabled());

async function check(name: string, fn: () => Promise<string>) {
  reset();
  try {
    results.push({ name, ok: true, detail: await fn() });
  } catch (err) {
    results.push({ name, ok: false, detail: (err as Error).message.split("\n")[0] });
  }
  console.log(`${results.at(-1)!.ok ? "PASS" : "FAIL"} ${name}: ${results.at(-1)!.detail}`);
}
function must(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg);
}

await check("Mic denied: clear message, typing still works", async () => {
  const { browser, page } = await open([], false);
  try {
    await page.click("#mic");
    await page.waitForSelector("#log .err");
    const err = await last(page, "#log .err");
    must(/blocked/.test(err ?? ""), `error was: ${err}`);
    await typeIn(page, "which customers have pending follow-ups");
    await idle(page);
    must(/Ramesh/.test((await last(page, "#log .bot")) ?? ""), "typed turn did not answer");
    return `"${err}"; typed turn answered`;
  } finally {
    await browser.close();
  }
});

for (const [name, file] of [["Silence: nothing is sent, owner is told", audio.silence], ["Background noise only: not taken as speech", audio.noise]] as const) {
  await check(name, async () => {
    const { browser, page } = await open([`--use-file-for-fake-audio-capture=${file}%noloop`, "--use-fake-ui-for-media-stream"]);
    try {
      const before = fake.calls.stt;
      await page.click("#mic");
      await page.waitForSelector("#log .note", { timeout: 10_000 });
      const note = await last(page, "#log .note");
      must(/didn't hear/.test(note ?? ""), `note was: ${note}`);
      must(fake.calls.stt === before, "audio was sent to speech-to-text");
      must(await alive(page), "buttons left disabled");
      return `"${note}"; no speech-to-text call`;
    } finally {
      await browser.close();
    }
  });
}

for (const [name, file] of [["Speech: stops by itself, shows Heard as, answers", audio.speech], ["Speech with shop noise: stops by itself, answers", audio.noisySpeech]] as const) {
  await check(name, async () => {
    const { browser, page } = await open([`--use-file-for-fake-audio-capture=${file}%noloop`, "--use-fake-ui-for-media-stream"]);
    try {
      const t0 = Date.now();
      await talk(page);
      await idle(page);
      const heard = await last(page, "#log .me");
      must(/^Heard as/.test(heard ?? ""), `user bubble: ${heard}`);
      must(/Ramesh/.test((await last(page, "#log .bot")) ?? ""), "no reply");
      await page.waitForFunction(() => (window as any).states.some((s: string) => s.startsWith("Speaking")), null, { timeout: 5000 });
      const states = [...new Set((await page.evaluate(() => (window as any).states)) as string[])].filter(Boolean).map((s) => s.split("…")[0]);
      must(states.includes("Listening") && states.includes("Thinking") && states.includes("Speaking"), `states: ${states}`);
      const played = (await page.evaluate(() => (window as any).played)) as { src: string }[];
      must(!played.some((p) => isFiller(p.src)), "a keyword phrase played a filler");
      return `stopped and answered in ${((Date.now() - t0) / 1000).toFixed(1)} s; states ${states.join(" > ")}; no filler`;
    } finally {
      await browser.close();
    }
  });
}

await check("Speech from the first moment: heard, not taken as room noise", async () => {
  const { browser, page } = await open([`--use-file-for-fake-audio-capture=${audio.speechAtOnce}%noloop`, "--use-fake-ui-for-media-stream"]);
  try {
    await talk(page);
    await idle(page);
    must((await page.locator("#log .me").count()) > 0, `nothing was sent; the page said: ${await last(page, "#log li")}`);
    must(/^Heard as/.test((await last(page, "#log .me")) ?? ""), "no Heard as");
    must(/Ramesh/.test((await last(page, "#log .bot")) ?? ""), "no reply");
    return "words in the first 0.3 s were sent to speech-to-text and answered";
  } finally {
    await browser.close();
  }
});

await check("Two minutes of talk: stops at 15 s, still answers", async () => {
  const { browser, page } = await open([`--use-file-for-fake-audio-capture=${audio.long}%noloop`, "--use-fake-ui-for-media-stream"]);
  try {
    const t0 = Date.now();
    await talk(page);
    await page.waitForFunction(() => [...document.querySelectorAll("#log .note")].some((n) => /15 seconds/.test(n.textContent!)), null, { timeout: 20_000 });
    const stoppedAt = (Date.now() - t0) / 1000;
    await idle(page);
    must(/Ramesh/.test((await last(page, "#log .bot")) ?? ""), "no reply after the cut");
    must(stoppedAt < 17, `stopped at ${stoppedAt} s`);
    return `stopped at ${stoppedAt.toFixed(1)} s with a note, then answered`;
  } finally {
    await browser.close();
  }
});

await check("Speech-to-text fails: message + Retry, then Retry works", async () => {
  const { browser, page } = await open([`--use-file-for-fake-audio-capture=${audio.speech}%noloop`, "--use-fake-ui-for-media-stream"]);
  try {
    fake.mode.stt = "500";
    await talk(page);
    await idle(page);
    const err = await last(page, "#log .err");
    must(/speech service/.test(err ?? ""), `error: ${err}`);
    must(await alive(page), "buttons dead after the failure");
    fake.mode.stt = "ok";
    await page.locator("#log .err button", { hasText: "Retry" }).click();
    await idle(page);
    must(/Ramesh/.test((await last(page, "#log .bot")) ?? ""), "retry did not answer");
    return `"${err}" then Retry answered`;
  } finally {
    await browser.close();
  }
});

await check("Hands-free: talk in the shop shows nothing; “Trishar, …” is answered; off stops the mic", async () => {
  const { browser, page } = await open([`--use-file-for-fake-audio-capture=${audio.speech}`, "--use-fake-ui-for-media-stream"]);
  const room = "Ravi, pass me that sugar packet";
  try {
    fake.mode.transcript = room;
    const stt = fake.calls.stt;
    await page.click("#handsfree");
    await page.waitForFunction(() => document.body.dataset.state === "waiting");
    for (let i = 0; i < 150 && fake.calls.stt === stt; i++) await page.waitForTimeout(100);
    must(fake.calls.stt > stt, "hands-free sent nothing to speech-to-text");
    await page.waitForTimeout(1000);
    must((await page.locator("#log li").count()) === 0, "talk in the shop appeared in the conversation");
    fake.mode.transcript = "Trishar, which customers have pending follow-ups?";
    await page.waitForFunction(() => /Ramesh/.test(document.querySelector("#log .bot")?.textContent ?? ""), null, { timeout: 25_000 });
    fake.mode.transcript = room;
    const heard = await last(page, "#log .me");
    must(/Heard as\s*which customers/.test(heard ?? ""), `heard: ${heard}`);
    await page.click("#handsfree");
    must((await page.getAttribute("#handsfree", "aria-pressed")) === "false", "the switch did not turn off");
    await page.waitForTimeout(1500); // a take already on its way may finish
    const off = fake.calls.stt;
    await page.waitForTimeout(6000);
    must(fake.calls.stt === off, "the mic kept sending after hands-free was turned off");
    return `room talk ignored, then "${heard}" answered; off sent nothing more`;
  } finally {
    reset();
    await browser.close();
  }
});

await check("Claude hangs: a filler plays within 0.5 s, then the quick rules answer; no Claude note", async () => {
  const { browser, page } = await open();
  try {
    fake.mode.claude = "hang";
    if (!(await page.locator("#text").isVisible())) await page.click("#type");
    await page.fill("#text", "set a reminder for them");
    const t0 = Date.now();
    await page.press("#text", "Enter");
    await idle(page);
    const s = (Date.now() - t0) / 1000;
    must(!/Claude|timed out/.test((await page.locator("#log").textContent()) ?? ""), "a Claude note reached the owner");
    must(/[Ww]hen|day and time|ఎప్పుడు/.test((await last(page, "#log .bot")) ?? ""), "no reply from the rules");
    must(await alive(page), "buttons dead");
    const played = (await page.evaluate(() => (window as any).played)) as { src: string; at: number }[];
    const fill = played.find((p) => isFiller(p.src));
    must(fill, "no filler played");
    const fillMs = fill!.at - t0;
    must(fillMs < 500, `filler started after ${fillMs} ms`);
    return `filler started ${fillMs} ms after sending; the rules answered in ${s.toFixed(1)} s with no note`;
  } finally {
    await browser.close();
  }
});

await check("Voice reply fails: text stays, Try voice again works", async () => {
  const { browser, page } = await open();
  try {
    fake.mode.tts = "500";
    await page.click("[data-say]:visible >> nth=0");
    await idle(page);
    await page.waitForSelector("#log .note button", { timeout: 8000 });
    must(/Ramesh/.test((await last(page, "#log .bot")) ?? ""), "text reply missing");
    fake.mode.tts = "ok";
    await page.locator("#log .note button", { hasText: "Try voice again" }).click();
    await page.waitForFunction(() => (window as any).states.some((s: string) => s.startsWith("Speaking")), null, { timeout: 8000 });
    return "text shown, voice note with button; second try played";
  } finally {
    await browser.close();
  }
});

// Playwright's own clicks count as taps, so the browser never refuses here; instead the page's
// first two play() calls are refused the way iOS refuses them, and the third is real.
await check("Autoplay refused (iOS rule, simulated): Play reply button, one tap plays", async () => {
  const { browser, page } = await open([], true, () => {
    let n = 0;
    const real = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      return n++ < 2 ? Promise.reject(new DOMException("refused", "NotAllowedError")) : real.call(this);
    };
  });
  try {
    await page.click("[data-say]:visible >> nth=0");
    await idle(page);
    const play = page.locator("#log .bot button", { hasText: "Play reply" });
    await play.waitFor({ timeout: 5000 });
    await play.click();
    await page.waitForFunction(() => (window as any).states.some((s: string) => s.startsWith("Speaking")), null, { timeout: 5000 });
    return "play was refused, the button appeared, one tap played it";
  } finally {
    await browser.close();
  }
});

await check("Double tap on a quick reply sends one turn; a reminder saves at once, once; Undo takes it back", async () => {
  const { browser, page } = await open();
  try {
    let turns = 0;
    page.on("request", (r) => r.url().endsWith("/api/turn") && turns++);
    await page.dblclick("[data-say]:visible >> nth=0");
    await idle(page);
    const fromDouble = turns;
    must(fromDouble === 1, `${fromDouble} turns sent`);
    await page.click("[data-say]:visible >> nth=2"); // reminder tomorrow 10 am: Guard's table saves it at once
    await idle(page);
    const done = (await last(page, "#log .done")) ?? "";
    must(/5 reminders saved/.test(done) && /10:00 am/i.test(done) && /undo/i.test(done), `done card: ${done}`);
    await typeIn(page, "yes");
    await idle(page);
    const again = await last(page, "#log .bot");
    must(/[Nn]othing/.test(again ?? ""), `a yes after it: ${again}`);
    must((await page.locator("#count").textContent()) === "5", "saved count is not 5");
    await page.click("#log .done button >> text=Undo");
    await idle(page);
    // The side panel reloads its count after the reply is shown: wait for it, do not race it.
    const cleared = await page.waitForFunction(() => document.getElementById("count")!.textContent === "0", null, { timeout: 5000 }).then(() => true, () => false);
    must(cleared, "Undo left reminders saved");
    return `double tap sent ${fromDouble} turn; a yes after it: "${again}"; 5 saved, then Undo left 0`;
  } finally {
    await browser.close();
  }
});

await check("Phone: follow-ups and reminders open as a bottom sheet; Escape closes it", async () => {
  const { browser, page } = await open();
  try {
    must(!(await page.locator("#pending").isVisible()), "lists visible without opening");
    await page.click("#lists");
    await page.locator("#sheet #pending li").first().waitFor({ timeout: 3000 });
    const rows = await page.locator("#sheet #pending li").count();
    const last4 = await page.locator("#sheet #pending li small").first().textContent();
    must(rows === 5 && /••••\s\d{4}$/.test(last4 ?? ""), `rows ${rows}, "${last4}"`);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !(document.getElementById("sheet") as HTMLDialogElement).open);
    must(!(await page.locator("#pending").isVisible()), "still open after Escape");
    return `${rows} follow-ups with last 4 digits only; Escape closed it`;
  } finally {
    await browser.close();
  }
});

await check("Masked phone stays on one line at 320, 375, 1024 and 1440 px", async () => {
  const { browser, page } = await open();
  try {
    const seen: string[] = [];
    for (const width of [320, 375, 1024, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      if (await page.locator("#lists").isVisible()) await page.click("#lists");
      await page.locator("#pending .phone").first().waitFor();
      const lines = await page.evaluate(() => [...document.querySelectorAll("#pending .phone")].map((e) => e.getClientRects().length));
      must(lines.length === 5 && lines.every((n) => n === 1), `at ${width} px: ${lines}`);
      if (await page.locator("#sheet").evaluate((d) => (d as HTMLDialogElement).open)) await page.keyboard.press("Escape");
      seen.push(`${width}`);
    }
    return `all 5 masked numbers on one line at ${seen.join(", ")} px`;
  } finally {
    await browser.close();
  }
});

await check("Reset demo (from the phone's sheet): asks first, then reminders are cleared", async () => {
  const { browser, page } = await open();
  try {
    await page.click("[data-say]:visible >> nth=2"); // reminder tomorrow 10 am, saved at once
    await idle(page);
    const saved = await page.waitForFunction(() => document.getElementById("count")!.textContent !== "0", null, { timeout: 5000 }).then(() => true, () => false);
    must(saved, "nothing saved to reset");
    let asked = "";
    page.once("dialog", (d) => ((asked = d.message()), d.accept()));
    await page.click("#lists");
    const reloaded = page.waitForEvent("load"); // before the click, so a quick reload is not missed
    await page.click("#sheet #reset");
    await reloaded;
    await page.waitForFunction(() => !document.getElementById("mic")!.hidden && document.getElementById("count")!.textContent === "0");
    must(/Reset the demo\?/.test(asked), `confirm text: ${asked}`);
    return `asked "${asked.split("?")[0]}?", then 0 saved reminders after the reload`;
  } finally {
    await browser.close();
  }
});

await check("Reload keeps this tab's conversation; New chat and a new tab start their own; Session history shows it", async () => {
  const { browser, page } = await open();
  try {
    await typeIn(page, "Which customers have pending follow-ups?");
    await idle(page);
    await page.reload();
    await page.waitForSelector("#log li.me", { timeout: 10_000 });
    const said = await page.locator("#log li.me").first().textContent();
    must(said === "Which customers have pending follow-ups?", `after reload: ${said}`);
    must(await page.locator("#empty").isHidden(), "the empty screen shows over the conversation");
    // New chat: the same tab starts an empty conversation under a new session key.
    const key = () => page.evaluate(() => sessionStorage.getItem("trishar.session"));
    const before = await key();
    await Promise.all([page.waitForEvent("load"), page.click("#newchat")]);
    await page.waitForFunction(() => !(document.getElementById("send") as HTMLButtonElement).disabled, null, { timeout: 15_000 });
    must((await page.locator("#log li.me").count()) === 0, "New chat kept the old conversation");
    must((await key()) !== before, "New chat kept the old session key");
    const tab = await page.context().newPage();
    await tab.goto(app.url);
    await tab.waitForFunction(() => !(document.getElementById("send") as HTMLButtonElement).disabled, null, { timeout: 15_000 });
    must((await tab.locator("#log li.me").count()) === 0, "a new tab shows another tab's conversation");
    await tab.goto(`${app.url}/sessions`);
    await tab.click(".session a >> nth=0", { timeout: 5000 });
    await tab.waitForSelector(".turn", { timeout: 5000 });
    const shown = (await tab.locator(".turn").first().textContent()) ?? "";
    must(shown.includes("Which customers have pending follow-ups?"), `history page: ${shown}`);
    return `reload kept "${said}"; a new tab started empty; the history page shows the session`;
  } finally {
    await browser.close();
  }
});

await check("Starting up: the page says Getting ready and its buttons wait until the server is warm", async () => {
  fake.mode.tts = "hang"; // warm-up waits out the 5 s TTS timeout
  const calls = fake.calls.tts;
  const slow = await startApp(fake.url, {}, false);
  while (fake.calls.tts < calls + 7) await new Promise((r) => setTimeout(r, 20)); // all 7 warm-up calls are hanging
  reset();
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined });
  try {
    const page = await (await browser.newContext({ viewport: { width: 375, height: 812 } })).newPage();
    await page.goto(slow.url);
    await page.waitForFunction(() => document.getElementById("state")!.textContent!.startsWith("Getting ready"));
    must(await page.locator("#send").isDisabled(), "send works before ready");
    must(await page.locator("[data-say] >> nth=0").isDisabled(), "prompt works before ready");
    must(await page.locator("#mic").isHidden(), "mic shown before ready");
    const t0 = Date.now();
    await page.waitForFunction(() => !document.getElementById("mic")!.hidden, null, { timeout: 12_000 });
    must(!(await page.locator("#state").textContent())!.startsWith("Getting ready"), "still says Getting ready");
    must(!(await page.locator("[data-say] >> nth=0").isDisabled()), "prompt still waiting");
    return `"Getting ready…" with buttons waiting, then ready ${((Date.now() - t0) / 1000).toFixed(1)} s later`;
  } finally {
    await browser.close();
    await slow.stop();
  }
});

await check("Keys never reach the browser (page, scripts, every response)", async () => {
  const { browser, page, seen } = await open();
  try {
    await page.click("[data-say]:visible >> nth=0");
    await idle(page);
    await page.waitForTimeout(1500);
    const html = await page.content();
    const leak = [html, ...seen].some((t) => t.includes(KEYS.sarvam) || t.includes(KEYS.anthropic));
    must(!leak, "a key appeared in the browser");
    return `${seen.length} responses checked, no key`;
  } finally {
    await browser.close();
  }
});

await app.stop();
await fake.close();
const pass = results.filter((r) => r.ok).length;
let md = `# Browser checks\n\nRun ${new Date().toISOString()} in headless Chromium at 375 px against the fake Sarvam and Claude, with fake microphone input. ${pass}/${results.length} pass.\n\n| Case | Result | What happened |\n|---|---|---|\n`;
for (const r of results) md += `| ${r.name} | ${r.ok ? "pass" : "FAIL"} | ${r.detail.replaceAll("|", "/")} |\n`;
md += `\nNot covered here: real iOS Safari and Android Chrome, a real microphone in a real shop. Check those by hand before the demo.\n`;
writeFileSync("eval/browser.md", md);
console.log(`\n${pass}/${results.length} pass, wrote eval/browser.md`);
process.exit(pass === results.length ? 0 : 1);
