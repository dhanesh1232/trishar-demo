# Next

## Done on 13 Dec 2026

All on the `final-fixes` branch and pushed. 91 tests and 19 browser checks pass.

- Reminder facts: every answer about saved reminders is read from the saved list, never guessed by ERIX's model (fefd0ab).
- Show reminders by voice, with a day: "show the reminders for tomorrow", "Lakshmi reminder undaa?" (fefd0ab).
- Folder layout: pipeline steps in `src/core`, speech and every Claude call in `src/ai`, app limits in `src/app` (766ce9a, d016842).
- Remove by voice: "remove Dhanesh reminder for today" removes that person's reminders for that day at once and
  says how many and when. "Undo" brings them back. With no name, nothing is removed (4f85da4).
- Reminder by name (bug fix): "set reminder for Ravi tomorrow at 10 am" saved reminders for the 5 customers due and
  none for Ravi. Now only the person named. A name that matches no customer saves nothing. The same person at the
  same time is never saved twice (637c453).
- Reschedule by voice: "move Ravi's reminder to 4 pm", "reschedule Ravi from tomorrow 10 am to day after tomorrow 11 am".
  Says the old and the new time; "undo" puts the old time back. A new reminder for someone who already has one at
  another time asks "Shall I move it?" instead of adding a second one (12a418e).
- Sessions: each browser tab is one session. A reload or hard reload keeps its conversation; a new tab or Reset
  starts a new one. Session history at `/sessions` (laptop only), one page per session id, with each turn's timing (a630e75).
- Slow replies: cause found and measured (next section). The voice log now shows each reply's length.

## Next, in this order

### 1. Slow replies (cause found 13 Dec 2026)

Log from the founder's voice test (times only):

```
turn: heard in 1684 ms, answered in 3108 ms (claude)   tts: first sound in 159 ms
turn: heard in 358 ms, answered in 2004 ms (claude)    tts: first sound in 139 ms
turn: heard in 666 ms, answered in 9 ms (rules)        tts: first sound in 2565 ms
turn: heard in 338 ms, answered in 2 ms (rules)        tts: first sound in 2550 ms
turn: heard in 435 ms, answered in 2 ms (rules)        tts: first sound in 3542 ms
```

Probe on 13 Dec (typed turns, rules answer in 0 to 6 ms, only the voice start measured):

```
after a pause:      1561 ms, then 476, 226, 223 ms (replies of 31 to 76 characters)
after 30 s quiet:   timed out (no voice at all); 3 s later 488 ms
after 30 s quiet:   881 ms; 3 s later 133 ms
```

New connections from this laptop (connect time in seconds, 6 tries each):

```
api.sarvam.ai       0.03 0.03 0.03 1.05 1.05 1.06
www.google.com      0.03 2.05 2.05 2.04 0.02 0.02
api.anthropic.com   0.05 0.01 2.04 3.07 2.04 1.02
```

- Cause: about half of all new internet connections from this laptop stall 1 to 3 seconds before they connect
  (the first connect packet is lost and sent again). Sarvam, Google and Anthropic all show it, so it is this
  laptop's network (WSL2 or the Wi-Fi), not Trishar's code and not Sarvam.
- Trishar opens a new connection after a quiet pause, so the first reply after a pause starts 1 to 5 seconds late,
  and sometimes the voice times out. A reply right after another starts in 0.1 to 0.5 seconds.
- Not the cause: the reply's length (a 31-character reply was the slowest) or the brain rules (0 to 9 ms).
- Fixed cost on every voice turn: 0.9 s of quiet before the recording is sent, 0.3 to 0.7 s of speech to text,
  and 2 to 3 s of Claude when the rules miss ("can you hear me" has no rule).

Fix plan, seconds first:

1. Warm the line while the owner speaks: when the mic opens, the server makes one free request to Sarvam (and to
   Claude when it may answer), so the connection is open before the words arrive. Saves 1 to 3 s after a pause. About 45 minutes.
2. Voice start: give up on a stuck first voice request after 2.5 s instead of 5 s, and try once more on a new
   connection. Saves 2.5 s in the worst case, and the voice never goes missing. About 30 minutes.
3. "Can you hear me", "are you there", "vintunnava": answered by the rules with a ready-made sound, no Claude.
   Saves 2 to 3 s. About 45 minutes.
4. Check the finale network: run the connect test above on the venue Wi-Fi or a phone hotspot. If the stall is gone
   there, fixes 1 and 2 matter less. On this laptop, try WSL's mirrored networking. 10 minutes.
5. Later, milliseconds: 0.9 s of quiet down to 0.7 s; hands-free sends less silence to speech to text.

### 2. ERIX-off fixes (about 2 hours)

Each is one commit with one test. Run the linked tests, then the full `npm test`, then the browser check.

- ERIX not connected and the owner asks for WhatsApp, a call, a note or a stage move: say
  "Connect ERIX first" in the owner's language, instead of the general help line. Nothing is sent. About 30 minutes.
- ERIX not connected: the follow-up list and the spoken answer say these are sample customers. About 20 minutes.
- ERIX says "too many requests" (429): say how many seconds to wait, from ERIX's own answer. About 15 minutes.
- A read (list, follow-ups) that times out: try once more. Never retry a write (WhatsApp, call, note, stage). About 30 minutes.
- Skip: keeping the last ERIX list on disk for when ERIX is off. It stores customer data on the laptop and the list goes stale.

### 3. Restyle: colours, font and spacing only

- Do not change the structure: same layout, same elements, same ids. The 19 browser checks must pass unchanged.
  The new Session history page gets the same colours and font.
- Direction: emerald green as the main colour, in light and dark mode. Look up current emerald palettes
  and Indian-language font support before choosing (research first).
- Every text and button colour keeps readable contrast (WCAG AA). Telugu text must render well in the chosen font.
- Change only the colour, font and spacing values at the top of the page's style. Show before and after screenshots at 375 px and 1440 px.

### 4. Low priority, after 1 to 3: reminders by voice, and leads

Found by the founder's voice tests on 12 and 13 Dec 2026. The reminder facts, showing, removing and
moving reminders by voice, and keeping conversations across reloads are done (see the top).

- Day words: weekday names ("Monday", "somavaram") are not understood, only today, tomorrow and day after.
  This also limits "move Ravi's reminder to Monday". A reminder set on Saturday for Monday must be found on
  Sunday as "tomorrow". About 30 minutes.
- Session history keeps growing: no delete or trim yet. Add "Reset demo also clears history" or a trim
  before real use. About 20 minutes.
- "Send WhatsApp" asked back something like "Show WhatsApp?". Repeat the test, read the activity log, and fix
  the read-back wording. About 30 minutes, after the cause is known.
- Founder's rule, 13 Dec 2026: in another app (ERIX), a non-sensitive action runs at once, without a yes.
  Guard's table keeps one test for "non-sensitive": the customer sees nothing, no money moves, and Trishar
  can undo it with an ERIX tool. An action that fails any of the three still waits for a yes.
  - Setting a follow-up date in ERIX (crm_followups_set) passes: undo sets the old date back.
  - Adding a lead (crm_contacts_create) has no undo: ERIX has no tool to delete or archive a lead
    (checked 13 Dec 2026 in Trishar's tool list and in the ERIX code). Decided 13 Dec 2026: a new lead
    in ERIX waits for one yes, after the number check: "Dhanesh, 98787 45543. Save in ERIX?" Also check
    that a new lead in ERIX does not start an automatic WhatsApp to the customer.
  - A note still waits for a yes: ERIX cannot delete a note. A stage move still waits: it may start ERIX automations.
- New request: "Trishar, add Dhanesh lead with this number". Needs a decision before building:
  - Adding a lead in ERIX is a change in another app. See the rule above for when it runs at once.
    ERIX lists crm_contacts_create, but Trishar does not use it yet.
  - The number is checked before anything is saved, in code, not by the model: an Indian mobile has
    10 digits and starts with 6 to 9. "+91", a leading 0, spaces and dashes are removed first; digits said
    as words or in Telugu or Hindi script are turned into numbers.
  - A wrong number is never saved. Trishar keeps the name and asks only for the number again:
    "Boss, that mobile number looks wrong. Can you say it again?" After two wrong tries it stops and asks
    the owner to type the number. "9878745543210" has 13 digits and is refused this way.
  - The activity log and the screen show only the last 4 digits of the number.
  - Founder's rule, 13 Dec 2026: when the other app cannot do it (ERIX not connected, the tool switched
    off, or no such tool), Trishar saves it in its own memory instead and says so plainly:
    "ERIX doesn't allow this right now, so I saved it in Trishar's memory." No work on the ERIX platform
    for this.
    - Only things that are records: a lead (name and number), a note, a follow-up date. A WhatsApp or a
      call cannot be "saved": Trishar says nothing was sent, and offers a reminder to do it later.
    - Trishar never says "saved in ERIX" for these. The screen marks them "In Trishar memory".
    - Saved at once (Trishar's own record, so Guard allows it) and verified by reading back; "undo" and
      "remove Dhanesh lead" delete it; Reset demo clears it. The number check above runs first.
    - Nothing is copied to ERIX later by itself. Moving it to ERIX later is a change in another app and
      waits for a yes.
    - Privacy: customer names and phone numbers stay on the laptop, in one file readable only by its owner.
      The activity log and the screen show only the last 4 digits.
    - About 2 hours with tests, built on Memory plan B below.
  - About 2 to 3 hours with tests.

## After the finale: data dashboard (laptop only)

Decided 12 Dec 2026: not for the finale. Build later, and open it only on the laptop that runs Trishar.

- Voice: "Trishar, dashboard chupinchu" opens it; "dashboard close cheyyi" ends it at once.
- What it shows: all customers, customers with a follow-up tomorrow, and customers ERIX marks as lost.
  "Lost" needs ERIX connected; sample customers have no status. Check how real ERIX names the lost status first.
- Session: a 32-byte random key, kept in server memory with a 15-minute expiry. No Redis. A server restart ends every session.
  After expiry the page clears itself and the link answers "expired".
- Data is read from ERIX when the page asks. Nothing is copied or stored. Phone numbers show the last 4 digits only.
- Page headers: no-store, no-referrer, noindex. The key stays out of server logs.
- Pipeline: Ears, Intent (rules first, then Claude), Mark (which lists), Guard (a read, so ALLOW;
  closing it is its undo), Strike (make the session, then read it back to verify), Memory (activity log), Mouth.
- Size: about 3 hours with tests.
- Gemini backup (decided 13 Dec 2026, after the finale): when Claude is down, `gemini-3.5-flash-lite` (Interactions API, `store=false`, `GEMINI_API_KEY`) reads what was said before the rules do; its cost counts in the ₹200 a day / ₹3,000 a month caps.
- Remove the Cartesia and ElevenLabs backup voices (only Claude, Sarvam and Gemini are used); when Sarvam's voice is down, one retry, then text with "Voice is not working".
- Live captions (decided 13 Dec 2026): the owner's words appear in the chat while they speak, through Sarvam realtime STT (`wss://api.sarvam.ai/speech-to-text-realtime/ws`, key in a header, so the connection stays on the server; partials to the page by Server-Sent Events); its `speech_end` starts the turn at once, about 1 s sooner; if it fails, today's record-and-upload path. Confirm the model name first; about 1 day with tests (a fake WebSocket server: hand-written or the `ws` package, founder decides).

## Only if time is left: Memory, plan B (saved reminders into one Memory place)

Today the saved reminders are read, saved and cleared inside the server file. Move only
those three into one Memory file, so the pipeline's Memory step has one home.

- Move: read reminders, add reminders (temp file, then rename), clear reminders on reset.
- Do not move: conversations, the activity log, the spend total, the ERIX sign-in.
- No change in what Trishar does or says. Same file on disk, same format.
- One commit. Linked tests: the reset tests and the save tests. Then the full `npm test`.
- Size: about 20 minutes, 6 places in the server file.

Later, as its own change: conversations (short memory). Risk: reset logic sits next to it.
