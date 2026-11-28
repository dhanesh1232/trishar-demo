# Browser checks

Run 2026-11-28T13:57:23.625Z in headless Chromium at 375 px against the fake Sarvam and Claude, with fake microphone input. 14/14 pass.

| Case | Result | What happened |
|---|---|---|
| Mic denied: clear message, typing still works | pass | "Microphone access was blocked. Allow it in the browser settings, or type instead."; typed turn answered |
| Silence: nothing is sent, owner is told | pass | "I didn't hear anything. Tap the mic and speak, or type."; no speech-to-text call |
| Background noise only: not taken as speech | pass | "I didn't hear anything. Tap the mic and speak, or type."; no speech-to-text call |
| Speech: stops by itself, shows Heard as, answers | pass | stopped and answered in 4.1 s; states Listening > Listening > Listening > Listening > Thinking > Tap the mic and speak > Speaking; no filler |
| Speech with shop noise: stops by itself, answers | pass | stopped and answered in 4.1 s; states Listening > Listening > Listening > Listening > Thinking > Tap the mic and speak > Speaking; no filler |
| Two minutes of talk: stops at 15 s, still answers | pass | stopped at 15.3 s with a note, then answered |
| Speech-to-text fails: message + Retry, then Retry works | pass | "The speech service didn't answer. Tap Retry, or type instead.Retry" then Retry answered |
| Claude hangs: a filler plays within 0.5 s, then the quick rules answer with a notice | pass | filler started 190 ms after sending; answered in 4.6 s; "Claude timed out, so quick rules answered." |
| Voice reply fails: text stays, Try voice again works | pass | text shown, voice note with button; second try played |
| Autoplay refused (iOS rule, simulated): Play reply button, one tap plays | pass | play was refused, the button appeared, one tap played it |
| Double tap on a quick reply sends one turn; yes twice saves once | pass | double tap sent 1 turn; second yes: "Nothing is waiting for a yes. Ask me about pending follow-ups first."; 5 reminders saved |
| Phone: follow-ups and reminders open as a bottom sheet; Escape closes it | pass | 5 follow-ups with last 4 digits only; Escape closed it |
| Starting up: the page says Getting ready and its buttons wait until the server is warm | pass | "Getting ready…" with buttons waiting, then ready 3.8 s later |
| Keys never reach the browser (page, scripts, every response) | pass | 15 responses checked, no key |

Not covered here: real iOS Safari and Android Chrome, a real microphone in a real shop. Check those by hand before the demo.
