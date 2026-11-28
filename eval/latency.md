# Time to first sound

Measured 2026-11-28T08:02:33.437Z from this machine against http://localhost:3000. "Sound" is the first audio bytes reaching the client after the upload starts. A phone adds the 0.9 s of quiet the mic waits for before sending, plus network.

| Turn | Path | Reply text | First sound |
|---|---|---|---|
| voice en1~pooja | rules | 563 ms | 864 ms |
| voice te2~pooja | rules | 312 ms | 654 ms |
| voice mx2~tarun | rules | 320 ms | 639 ms |
| voice en2~tarun | rules | 264 ms | 557 ms |
| voice te1~tarun | rules | 304 ms | 674 ms |
| voice mx1~pooja | rules | 380 ms | 694 ms |
| typed "Who do I still need to call back?" | claude | 1801 ms | 2525 ms |
| typed "Inka evariki call cheyyali?" | claude | 2226 ms | 2534 ms |
| typed "Ping them tomorrow at 10 am" | claude | 1321 ms | 1599 ms |
| typed "Repu poddunne padi ki valla gurinchi gurthu chey" | claude | 2210 ms | 2468 ms |

Voice turns (speech-to-text, quick rules, voice): median first sound 674 ms.
Turns that needed Claude (typed): median first sound 2525 ms.
