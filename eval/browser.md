# Browser checks

Run 2026-11-28T07:32:05.896Z in headless Chromium at 375 px against the fake Sarvam and Claude, with fake microphone input. 12/12 pass.

| Case | Result | What happened |
|---|---|---|
| Mic denied: clear message, typing still works | pass | "Microphone access was blocked. Allow it in the browser settings, or type instead."; typed turn answered |
| Silence: nothing is sent, owner is told | pass | "I didn't hear anything. Tap the mic and speak, or type."; no speech-to-text call |
| Background noise only: not taken as speech | pass | "I didn't hear anything. Tap the mic and speak, or type."; no speech-to-text call |
| Speech: stops by itself, shows Heard as, answers | pass | stopped and answered in 4.9 s; states Listening > Thinking > Speaking |
| Speech with shop noise: stops by itself, answers | pass | stopped and answered in 9.1 s; states Listening > Thinking > Speaking |
| Two minutes of talk: stops at 15 s, still answers | pass | stopped at 15.6 s with a note, then answered |
| Speech-to-text fails: message + Retry, then Retry works | pass | "The speech service didn't answer. Tap Retry, or type instead.Retry" then Retry answered |
| Claude hangs: quick rules answer within the timeout, with a notice | pass | answered in 4.7 s; "Claude timed out, so quick rules answered." |
| Voice reply fails: text stays, Try voice again works | pass | text shown, voice note with button; second try played |
| Autoplay refused (iOS rule, simulated): Play reply button, one tap plays | pass | play was refused, the button appeared, one tap played it |
| Double tap on a quick reply sends one turn; yes twice saves once | pass | double tap sent 1 turn; second yes: "There's nothing to confirm right now. Ask me who needs a follow-up."; 5 reminders saved |
| Keys never reach the browser (page, scripts, every response) | pass | 5 responses checked, no key |

Not covered here: real iOS Safari and Android Chrome, a real microphone in a real shop. Check those by hand before the demo.
