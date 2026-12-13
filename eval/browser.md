# Browser checks

Run 2026-12-13T08:05:10.417Z in headless Chromium at 375 px against the fake Sarvam and Claude, with fake microphone input. 19/19 pass.

| Case | Result | What happened |
|---|---|---|
| Mic denied: clear message, typing still works | pass | "Microphone access was blocked. Allow it in the browser settings, or type instead."; typed turn answered |
| Silence: nothing is sent, owner is told | pass | "I didn't hear anything. Tap the mic and speak, or type."; no speech-to-text call |
| Background noise only: not taken as speech | pass | "I didn't hear anything. Tap the mic and speak, or type."; no speech-to-text call |
| Speech: stops by itself, shows Heard as, answers | pass | stopped and answered in 3.8 s; states Listening > Listening > Listening > Listening > Thinking > Tap the mic and speak > Speaking; no filler |
| Speech with shop noise: stops by itself, answers | pass | stopped and answered in 3.8 s; states Listening > Listening > Listening > Listening > Thinking > Tap the mic and speak > Speaking; no filler |
| Speech from the first moment: heard, not taken as room noise | pass | words in the first 0.3 s were sent to speech-to-text and answered |
| Two minutes of talk: stops at 15 s, still answers | pass | stopped at 15.1 s with a note, then answered |
| Speech-to-text fails: message + Retry, then Retry works | pass | "The speech service didn't answer. Tap Retry, or type instead.Retry" then Retry answered |
| Hands-free: talk in the shop shows nothing; “Trishar, …” is answered; off stops the mic | pass | room talk ignored, then "Heard aswhich customers have pending follow-ups?" answered; off sent nothing more |
| Claude hangs: a filler plays within 0.5 s, then the quick rules answer; no Claude note | pass | filler started 111 ms after sending; the rules answered in 8.5 s with no note |
| Voice reply fails: text stays, Try voice again works | pass | text shown, voice note with button; second try played |
| Autoplay refused (iOS rule, simulated): Play reply button, one tap plays | pass | play was refused, the button appeared, one tap played it |
| Double tap on a quick reply sends one turn; a reminder saves at once, once; Undo takes it back | pass | double tap sent 1 turn; a yes after it: "Nothing is waiting for a yes. Ask me about pending follow-ups first."; 5 saved, then Undo left 0 |
| Phone: follow-ups and reminders open as a bottom sheet; Escape closes it | pass | 5 follow-ups with last 4 digits only; Escape closed it |
| Masked phone stays on one line at 320, 375, 1024 and 1440 px | pass | all 5 masked numbers on one line at 320, 375, 1024, 1440 px |
| Reset demo (from the phone's sheet): asks first, then reminders are cleared | pass | asked "Reset the demo?", then 0 saved reminders after the reload |
| Reload keeps this tab's conversation; New chat and a new tab start their own; Session history shows it | pass | reload kept "Which customers have pending follow-ups?"; a new tab started empty; the history page shows the session |
| Starting up: the page says Getting ready and its buttons wait until the server is warm | pass | "Getting ready…" with buttons waiting, then ready 2.8 s later |
| Keys never reach the browser (page, scripts, every response) | pass | 19 responses checked, no key |

Not covered here: real iOS Safari and Android Chrome, a real microphone in a real shop. Check those by hand before the demo.
