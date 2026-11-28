# Eval results

Run 2026-11-28T13:58:06.386Z on 15 utterances (5 Telugu, 5 English, 5 mixed) plus 5 unseen phrasings written after the rules. A row passes when the intent, date, time and language are right **and** the reply follows the speech rules (Telugu names in Telugu script, the day and time in the spoken line, saved only after yes).

| Path | Pass (15) | Telugu | English | Mixed | Unseen | p50 time |
|---|---|---|---|---|---|---|
| App (quick rules, then Claude) | 15/15 (100%) | 5/5 | 5/5 | 5/5 | 5/5 | 2 ms |
| Claude only | 15/15 (100%) | 5/5 | 5/5 | 5/5 | 5/5 | 1237 ms |
| Quick rules only (demo mode) | 15/15 (100%) | 5/5 | 5/5 | 5/5 | 0/5 | 0 ms |

## App (quick rules, then Claude)

All pass.

## Claude only

All pass.

## Quick rules only (demo mode)

- un1: intent unknown
- un2: intent unknown
- un3: intent unknown
- un4: intent unknown
- un5: time null, names missing, day and time missing from speech, no clock time on screen
