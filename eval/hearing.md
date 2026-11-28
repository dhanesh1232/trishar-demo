# Hearing test

Run 2026-11-28T07:26:29.011Z. Clips: 30 clean, 30 noisy. "clean" and "noisy" are Bulbul voices (pooja_te_conversation, tarun_te_narration) saying the 15 eval utterances, so they are cleaner than a phone in a shop; "real" are recordings in eval/audio/real. A clip passes when the app gets the intent, date, time and language right from what was heard.

| Setting | clean pass | noisy pass | English | Telugu + mixed | median STT time |
|---|---|---|---|---|---|
| auto + transcribe | 30/30 | 30/30 | 20/20 | 40/40 | 265 ms |
| auto + codemix | 30/30 | 29/30 | 19/20 | 40/40 | 276 ms |
| te-IN + codemix | 30/30 | 29/30 | 19/20 | 40/40 | 248 ms |

## Misses

- auto + codemix, noisy en4~pooja.mp3: intent confirm. Heard: "ನೋಡು ನೋಡು save it."
- te-IN + codemix, noisy en4~pooja.mp3: intent confirm, lang te. Heard: "నోడు నోడు save it."

## What each setting heard (clean, pooja)

| Utterance | auto + transcribe | auto + codemix | te-IN + codemix |
|---|---|---|---|
| te1 | పెండింగ్ ఫాలోఅప్స్ ఎవరికి ఉన్నాయి? | Pending follow-ups ఎవరికి ఉన్నాయి? | Pending follow-ups ఎవరికి ఉన్నాయి? |
| te2 | రేపు ఉదయం 10 గంటలకు వాళ్ళకి రిమైండర్ పెట్టు. | రేపు ఉదయం 10:00 AM-కు వాళ్ళకి reminder పెట్టు. | రేపు ఉదయం 10:00 AM-కు వాళ్ళకి reminder పెట్టు. |
| te3 | అవును పెట్టు. | అవును, పెట్టు. | అవును, పెట్టు. |
| te4 | వద్దు, ఆపు. | వద్దు, ఆపు. | వద్దు, ఆపు. |
| te5 | ఎల్లుండి సాయంత్రం 4:30కు గుర్తు చేయి. | ఎల్లుండి సాయంత్రం 4:30-కు గుర్తు చేయి. | ఎల్లుండి సాయంత్రం 4:30-కు గుర్తు చేయి. |
| en1 | Which customer has pending follow-ups? | Which customer has pending follow-ups? | Which customer has pending follow-ups? |
| en2 | Sit reminder for them tomorrow at 10 a.m. | Set reminder for them tomorrow at 10 AM. | Sit reminder for them tomorrow at 10 AM. |
| en3 | Yes, go ahead. | Yes, go ahead. | Yes, go ahead. |
| en4 | No, do not save it. | No, do not save it. | No, do not save it. |
| en5 | Remind me about them the day after tomorrow at six in the evening. | Remind me about them the day after tomorrow at six in the evening. | Remind me about them the day after tomorrow at 6 in the evening. |
| mx1 | పెండింగ్ ఫాలో అప్స్ ఎవరికి ఉన్నాయి? | Pending follow-ups ఎవరికి ఉన్నాయి? | Pending follow-ups ఎవరికి ఉన్నాయి? |
| mx2 | రేపు మార్నింగ్ 10కి రిమైండర్ పెట్టు. | రేపు morning 10:00 కి reminder పెట్టు. | రేపు morning 10:00 కి reminder పెట్టు. |
| mx3 | సరే, సేవ్ చేయి. | సరే, save చేయి. | సరే, save చేయి. |
| mx4 | వద్దు, క్యాన్సిల్ చేయ. | వద్దు, cancel చేయ. | వద్దు, cancel చేయ. |
| mx5 | వాళ్ళందరికీ రేపు సాయంత్రం 5 గంటలకు రిమైండ్ చెయ్యి. | వాళ్ళందరికీ రేపు సాయంత్రం 5:00 PM-కు remind చెయ్యి. | వాళ్ళందరికీ రేపు సాయంత్రం 5:00 PM-కు remind చెయ్యి. |
