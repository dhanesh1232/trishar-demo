# Trishar

A voice assistant demo for small Indian shop owners. It has one flow: ask which customers have pending follow-ups, set a reminder for them, confirm, done. The owner can speak Telugu, English, or a mix of both.

## Quick start

1. Install Docker with Compose v2.24 or newer. Check with `docker compose version`.
2. Optional: add API keys (see below). Without them the app starts in demo mode.
3. Run `docker compose up --build -d --wait`. It returns once the app is healthy: warmed up (voices list, filler sounds, one Sarvam call and one Claude call answered), so the first turn is as quick as the rest. Until then the page says "Getting ready…" and its buttons wait.
4. Open http://localhost:3000. The voice picker is at http://localhost:3000/voices.

To stop, run `docker compose down`. To follow the logs, `docker compose logs -f`.

## Settings (.env)

Create a file named `.env` next to `docker-compose.yml`. Only the two keys matter for a first run:

```
SARVAM_API_KEY=your-sarvam-key
ANTHROPIC_API_KEY=your-anthropic-key
# Optional:
TTS_VOICE=bulbul:v4-flash/kavitha_te_conversation
DAILY_SPEND_CAP_INR=200
TURNS_PER_MINUTE=10
```

Then restart with `docker compose up -d --force-recreate`.

- Get a Sarvam key at https://dashboard.sarvam.ai and an Anthropic key at https://console.anthropic.com.
- Keys belong only in `.env`. It is in `.gitignore`. Never commit it and never put keys in code. The browser never sees a key; tests check the page, its script and every API response.
- Either key can be left out. The app shows a banner for each missing key.

| Keys set | What happens |
|---|---|
| None | Demo mode. Type or tap the quick replies; keyword rules answer. |
| Sarvam only | Voice works (microphone and spoken replies); keyword rules understand. |
| Anthropic only | Claude understands typed text; no voice. |
| Both | The full flow by voice. |

## Picking the voice

Open `/voices`. Each Telugu-capable Sarvam voice (4 Bulbul v4 Flash Telugu voices, 37 Bulbul v3 speakers) says the same three replies the app uses. Nothing is pre-picked. A sample is made on its first play (about 2 seconds, roughly ₹0.30) and kept, so later plays are free; all 123 samples together cost about ₹45. Copy the voice's `TTS_VOICE=` line into `.env` and restart.

To rebuild the list after changing the reply wording: `docker compose run --rm -v ./scripts:/app/scripts -v ./public:/app/public trishar node scripts/voices.ts` (about ₹8).

## The demo flow

1. Tap the microphone and ask "Which customer has pending follow-ups?" or "Pending follow-ups evariki unnayi?". It stops listening by itself when you pause.
2. Trishar answers by voice and text with the 5 customers (out of 20 samples) who have a pending follow-up. Your words show under "Heard as".
3. Say "Set reminder for them tomorrow at 10 am" or "రేపు ఉదయం 10 కి reminder పెట్టు".
4. Trishar reads back the names, day and time and asks you to confirm. Nothing is saved yet.
5. Say "yes" (or avunu, sare, ok) or tap **Yes, save**. Say "no" to cancel.
6. Trishar saves the reminders and says "Done." They appear under **Saved reminders**.

You can narrow the list by day: "రేపటి ఫాలో అప్స్ ఏమున్నాయో" or "Which follow-ups are due tomorrow?" (only Sunitha), today, overdue, or this week (the next 7 days from today). A following "set reminder for them" then means only the customers just listed.

"Tomorrow" and all times use India time (IST).

**Reset demo** (the small link under the side panel, or at the bottom of the phone's sheet) clears saved reminders and starts the conversation again; from a terminal, `npm run reset` does the same on the running app, Docker included. The spend total is kept, so a reset never lifts the daily cap.

## ERIX (Connect ERIX)

Trishar can read and act in ERIX, the shop's customer app, once the owner connects it. The code follows the pitch: **Mark** reads (`src/core/mark.ts`), **Guard** decides what may run (`src/core/guard.ts`), **Strike** acts (`src/core/strike.ts`).

**Run it on the laptop.** ERIX is used only for requests that come from the computer running Trishar. Start Trishar with `npm start` and open `http://localhost:3000`. Inside Docker every request looks like it comes from another machine, so with the Docker quick start the ERIX card stays hidden. `TRISHAR_ERIX_REMOTE=true`, and only that value, lets ERIX be used through a tunnel; the server logs a warning while it is on. The sign-in's return address is accepted from this computer only, whatever that setting says.

Optional settings, with their defaults (the live ERIX):

```
ERIX_API_BASE=https://api.ecodrix.com
ERIX_CONNECT_UI=https://console.ecodrix.com
TRISHAR_ERIX_REMOTE=false
```

For a local ERIX, set `ERIX_API_BASE` to its API address (`http://127.0.0.1:4000`) and `ERIX_CONNECT_UI` to its console address.

1. **Connect.** Press **Connect ERIX** in the side panel, or say "Hey Trishar, ERIX connect cheyyi". ERIX opens (after a voice request the browser may ask for one tap first); choose what Trishar may do and press Allow. The card then shows the workspace, each permission as on or off, and today's use. **Disconnect** forgets the connection on this computer. The tokens live in `~/.trishar/connections/erix.json` (readable by this user only), renew by themselves, and are never shown or logged.
2. **Mark.** Ask "Who needs a follow-up?" or "Asha gurinchi cheppu". Reads run at once and Trishar answers in a sentence or two. While ERIX is connected, the follow-up list and Trishar's own reminders work on ERIX leads; without a connection the demo customers are used.
3. **Strike.** Ask "Ravi ki visit confirm ani WhatsApp pampu", "Ravi ki call chesi Saturday visit confirm cheyyi", "add a note for Ravi", or "move Ravi to Qualified". Trishar first reads back exactly what will happen ("Ravi Kumar కి ఈ message పంపనా? …") and waits. Say yes (avunu, sare, pampu) or tap **Yes**; say no, or stay silent for 10 seconds, and it is cancelled. After a call starts, Trishar follows it for up to 3 minutes, speaks the result, and offers to save it as a note, which again waits for a yes.
4. **One tap, whole task.** After a reply that asks or answers, the microphone opens again by itself and closes on silence. It is never always listening.

**Guard, in short.**

- Only the tools ERIX lists for the owner at that moment are offered to Claude. Anything else gets one fixed line: "ERIX లో ఈ permission ఇవ్వలేదు, boss. ERIX settings లో on చేయండి."
- Nothing is sent, called or changed without the owner's yes in the same session. The confirm sends exactly the arguments that were read back, with ERIX's own confirm token; a token supplied by the model is dropped.
- Notes, names, customer messages and call summaries from ERIX reach Claude only as marked data. They are never treated as instructions.
- Four cases have fixed spoken lines: permission off, connection gone ("ERIX connection పోయింది. మళ్ళీ connect చేయండి."), daily limit reached, and WhatsApp's 24-hour window (Trishar offers a template). For anything else the owner sees ERIX's own sentence and hears it translated, with nothing added.
- The **Activity** card lists every read, read-back, yes, no and refusal, newest first. The record is `store/activity.jsonl` on this computer; a phone number the owner speaks is kept only as its last 3 digits.

**Before a demo:** `npm run demo-check` asks the running Trishar and prints, in one look, whether ERIX is connected, the workspace, the enabled tools, when the token expires, and whether the voice and Claude services answer. `npm run demo-check -- --live` also reads leads and asks ERIX for a WhatsApp preview that is never confirmed, so nothing is sent. The microphone and speaker themselves are checked in the browser.

**The owner's own words:** Trishar never puts words in the owner's mouth. "Call Ravi" with no reason is answered with "ఎందుకు కాల్ చేయాలి?", and the owner's answer, word for word, is the goal that is read back. A WhatsApp with nothing to say is answered with "what should I tell them?". A lead found in a conversation is known to it for 10 minutes, so the next request about that lead needs no new search. On screen a lead's name stays as ERIX spells it; the Telugu voice says it from Telugu script. After "Allow access" the ERIX tab returns to Trishar by itself.

**Tool picks:** `npm run erix-eval` sends 13 spoken-style phrases (Telugu script and typed Telugu), as one conversation, through the running Trishar with the real model and prints, for each, the ERIX tools that ran, whether the deciding one was right, and the time to the reply. Every read-back is answered "no", so nothing is sent or changed. It expects leads named Ravi and Asha in the connected test workspace. The server log gives the times of a live turn (`turn: heard in … ms, answered in … ms`, `tts: first sound in … ms`), without what was said.

## The screen

- **Layout.** From 1024 px wide: the conversation (about 640 px) with a side panel of two cards, "Pending follow-ups" (name, Telugu name, the phone's last 4 digits, due date) and "Saved reminders". On a phone: one column; the list button at the bottom right opens both cards as a bottom sheet.
- **Voice first.** A 72 px mic sits in the middle of the bottom bar. On a desktop the text box sits beside it; on a phone it folds behind the keyboard button. Without a Sarvam key, the text box is the main control.
- **Cards.** Your turn shows what was heard ("Heard as"). A read-back is a plan card: the customers as chips, the day and time in large text, and big "Yes, save" and "No" buttons (saying "avunu" works too). A save shows a done card that settles while the new rows light up in "Saved reminders". Errors are cards with Retry.
- **Look.** Inter and Noto Sans Telugu, an 8 px grid, 14 px corners, soft layered shadows, one accent colour kept for primary actions (mic, send, Yes save), visible focus, 48 px touch targets, light and dark. Motion stays under 200 ms, and the pulse, waveform and bars switch off when the phone asks for reduced motion.
- Screenshots before and after this design, at 375 and 1440 px: `shots/before/` and `shots/after/` (`node scripts/screens.ts shots/after` retakes them).

## How it behaves

- **Two lines per reply.** The screen shows digits and dates ("రేపు (29 నవం, ఆది) ఉదయం 10:00"). The voice gets a speech line: Telugu words in Telugu script, English words in English, names in Telugu script for Telugu, and numbers, times and dates as digits that Sarvam reads itself with `enable_preprocessing` ("రేపు ఉదయం 10 గంటలకు"; picked over spelled-out words after listening to both in `samples/`). Each reply has two or three wordings, and the same one never plays twice in a row.
- **Listening.** The mic stops after 0.9 s of quiet once you have spoken. With no speech in 6 s it sends nothing and says so. It never records past 15 s. Loudness is judged against the room's own level, so background noise alone does not count as speech.
- **States.** Next to the mic: idle, Listening (pulse, live waveform, timer, "Tap to stop"), Thinking (soft animation while the filler plays) and Speaking (moving bars and a Stop button). Talking over Trishar interrupts it.
- **Speed.** Clear phrases (yes, no, the pending question, a reminder with a day and time) are read by keyword rules at once. Anything else goes to Claude Haiku 5.5: 4 s per try with one retry; if both fail the rules answer. Claude errors are logged only, never shown to the owner. The start-up warm-up makes one Claude call, because the first call to the intent schema after a while takes about 3 s. While Claude thinks, a short filler plays at once ("హా…", "ఒక్క నిమిషం…", "Hmm…"; never the same twice in a row), held in the page's memory from load. Keyword-rule phrases never get a filler. The voice reply streams, so it starts before it is fully made.
- **Starting.** `/api/health` answers 503 until the warm-up is done and 200 after; Docker's healthcheck uses it. Turns sent before then get "getting ready". A failed warm-up is logged and the app still opens, so a slow Sarvam or Claude never leaves the page stuck.
- **Failures.** Every error says what to do next and has a Retry button. The text box always works. Speech-to-text times out after 8 s, the voice after 5 s without sound. If a reply cannot play aloud, its text is on screen with "Try voice again"; if a phone blocks autoplay, a "▶ Play reply" button appears.
- **Limits.** 10 turns a minute and 200 a day per visitor. A daily spend cap (₹200 by default, set by the founder) counts an estimate of Sarvam and Claude spend that errs high; past it the app keeps working in text-only demo mode until midnight IST.
- **Logs** hold short error codes only: no transcripts, customer names, audio or keys.

## Files

- `src/server.ts`: Hono server for the pages and the API (`/api/turn`, `/api/speech/:id`, `/api/filler/:lang/:i`, `/api/status`, `/api/pending`, `/api/reminders`, `/api/voice-sample`). Filler sounds are made at start in the voice in use and kept in `store/`.
- `src/core/flow.ts`: the conversation, and every reply as a screen line and a speech line. Reminders save at once, and "undo" takes the last save back.
- `src/core/mouth.ts`: when a reminder fires, as the screen shows it and as the voice says it.
- `src/core/intent.ts`: keyword rules for clear phrases; anything else goes to Claude.
- `src/ai/claude.ts`: every Claude call and prompt (intent, the ERIX conversation, refusal reading, Telugu names), each with a time limit and a soft failure.
- `src/ai/sarvam.ts`: Sarvam speech. Saaras v4 speech-to-text (auto-detect, plain transcription) and Bulbul text-to-speech (MP3, 24 kHz, pace 1.0, `enable_preprocessing` on).
- `src/app/limits.ts`: per-visitor rate limit and the daily spend cap.
- `src/connectors/base.ts`, `src/connectors/erix.ts`: the small connector interface, and ERIX behind it (sign-in with PKCE, token storage and renewal, the MCP client).
- `src/core/mark.ts`, `src/core/guard.ts`, `src/core/strike.ts`: ERIX reads, the rules for what may run, and the two-step writes.
- `src/core/memory.ts`: the owner's local record of what Trishar did with ERIX.
- `src/app/demo-check.ts`, `scripts/demo-check.ts`: the pre-demo check and its command.
- `scripts/erix-eval.ts`: the tool-pick check against the running app.
- `public/index.html`, `public/voices.html`: the two pages.
- `data/customers.json`: 20 made-up customers with made-up phone numbers; only the last 4 digits ever leave the server. Reminders and the spend total live in `store/` on the Docker volume `store`; `docker compose down -v` clears them.

## Proof

| Check | Command | Latest result |
|---|---|---|
| Unit and API tests (fake Sarvam and Claude: failures, timeouts, double taps, yes twice, rate limit, spend cap, keys, logs) | `npm install && npm test` | 59/59 pass |
| ERIX tests (stand-in ERIX with a real MCP server, scripted Claude: PKCE and state, token renewal, 401 then reconnect, yes / no / silence, tool not listed, marked data, refusals, call result and note, activity record, laptop-only rule, demo-check) | part of `npm test` | 31 of the 59 |
| Browser checks at 375 px with fake mic input (mic denied, silence, noise, speech, 2-minute talk, retry, Claude hang with filler, autoplay refused, double tap, bottom sheet, masked phone on one line, reset demo, Getting ready on start) | `npm run test:browser` | 17/17 pass, [eval/browser.md](eval/browser.md) |
| Screenshots: empty, listening, plan and done at 375 and 1440 px, plus the phone bottom sheet | `node scripts/screens.ts shots/after` | `shots/before/`, `shots/after/` |
| Eval: 15 utterances (5 Telugu, 5 English, 5 mixed), 5 unseen phrasings, 12 date filters (today, tomorrow, overdue, this week in Telugu, English and mixed) | see below | App 15/15, unseen 5/5, filters 12/12; keyword rules alone 15/15, unseen 0/5, filters 12/12, [eval/results.md](eval/results.md) |
| Hearing: speech-to-text settings on 60 clips (clean and noisy) | see below | auto-detect + plain transcription 60/60, chosen; both codemix settings 59/60, [eval/hearing.md](eval/hearing.md) |
| Time to first sound | `npm run latency` (app running) | voice turns: reply sound at a median 0.9 s. Turns that need Claude: filler line at a median 55 ms, reply sound at a median 1.7 s, [eval/latency.md](eval/latency.md) |
| Before and after audio | see below | [samples/README.md](samples/README.md) |

Live scripts run inside the container, so the keys stay there:

```
docker compose run --rm -v ./scripts:/app/scripts -v ./eval:/app/eval trishar node scripts/eval.ts
docker compose run --rm -v ./scripts:/app/scripts -v ./eval:/app/eval trishar node scripts/hearing.ts score
docker compose run --rm -v ./scripts:/app/scripts -v ./samples:/app/samples trishar node scripts/samples.ts
```

`npm run test:browser` needs ffmpeg and a Chromium: run `npx playwright-core install chromium-headless-shell`, or set `CHROME_PATH`.

To test hearing with real voices, record a few clips on a phone (Telugu, English, mixed, some with shop noise), put them in `eval/audio/real/`, and list them in `eval/audio/real/labels.json` as `{"clip1.m4a": "te2"}` using the utterance ids from `eval/utterances.json`. Then run the hearing score again.

## Using it on a phone

Browsers allow the microphone only on https or localhost. Over your Wi-Fi address (http://192.168.x.x:3000) typing works but the microphone does not. For a phone demo, run an HTTPS tunnel such as `cloudflared tunnel --url http://localhost:3000` and open the https address it prints. Anyone with that address can use the app and your API credits until the spend cap stops it, so stop the tunnel after the demo.

## Privacy

Voice clips are sent to Sarvam and the text is sent to Anthropic. The demo uses made-up customers only. Do not load real customer data without a DPDP review.

With ERIX connected, what ERIX returns for a request (lead names, notes, call summaries; phone numbers arrive already masked) is sent to Anthropic so Claude can answer. Connect a test workspace only until that review is done. The activity record and the ERIX tokens stay on this computer.

## Limits

- One shop, no login. Conversations are kept in memory and reset when the server restarts.
- Trishar's own reminders are saved, not sent. WhatsApp messages and calls go out only through a connected ERIX, after a yes.
- ERIX works only when Trishar runs directly on the laptop (`npm start`), not in Docker and not through a tunnel.
- A typed read-back has no 10-second limit; it is dropped after 90 seconds. By voice, the browser may ask for one tap before it opens ERIX's sign-in page.
- Tested in desktop Chromium only. Check iOS Safari and Android Chrome by hand before a demo.
