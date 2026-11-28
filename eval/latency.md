# Time to first sound

Measured 2026-11-28T13:06:40.871Z from this machine against http://localhost:3000. "Filler" is when the first line of a Claude turn arrives: the page then plays a filler it already holds in memory. "Reply sound" is the first audio bytes of the reply after the upload starts. A phone adds the 0.9 s of quiet the mic waits for before sending, plus network.

| Turn | Path | Filler | Reply text | Reply sound |
|---|---|---|---|---|
| voice en1~pooja | rules | none | 1001 ms | 1391 ms |
| voice te2~pooja | rules | none | 595 ms | 956 ms |
| voice mx2~tarun | rules | none | 406 ms | 678 ms |
| voice en2~tarun | rules | none | 360 ms | 744 ms |
| voice te1~tarun | rules | none | 415 ms | 752 ms |
| voice mx1~pooja | rules | none | 528 ms | 889 ms |
| typed "Who do I still need to call back?" | claude | 197 ms | 1903 ms | 2210 ms |
| typed "Inka evariki call cheyyali?" | claude | 45 ms | 1447 ms | 1723 ms |
| typed "Ping them tomorrow at 10 am" | claude | 55 ms | 1164 ms | 1463 ms |
| typed "Repu poddunne padi ki valla gurinchi gurthu chey" | claude | 35 ms | 1202 ms | 1540 ms |

Voice turns (speech-to-text, quick rules, voice): median first sound 889 ms.
Turns that needed Claude (typed): filler at a median 55 ms, reply sound at a median 1723 ms.
