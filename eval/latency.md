# Time to first sound

Measured 2026-11-28T07:18:32.847Z from this machine against http://localhost:3000. "Sound" is the first audio bytes reaching the client after the upload starts. A phone adds the 0.9 s of quiet the mic waits for before sending, plus network.

| Turn | Path | Reply text | First sound |
|---|---|---|---|
| voice en1~pooja | rules | 802 ms | 1125 ms |
| voice te2~pooja | rules | 433 ms | 807 ms |
| voice mx2~tarun | rules | 1164 ms | 1474 ms |
| voice en2~tarun | rules | 343 ms | 627 ms |
| voice te1~tarun | rules | 223 ms | 549 ms |
| voice mx1~pooja | rules | 225 ms | 492 ms |
| typed "Who do I still need to call back?" | claude | 1528 ms | 1836 ms |
| typed "Inka evariki call cheyyali?" | claude | 2120 ms | 2403 ms |
| typed "Ping them tomorrow at 10 am" | claude | 1862 ms | 2116 ms |
| typed "Repu poddunne padi ki valla gurinchi gurthu chey" | claude | 1155 ms | 1466 ms |

Voice turns (speech-to-text, quick rules, voice): median first sound 807 ms.
Turns that needed Claude (typed): median first sound 2116 ms.
