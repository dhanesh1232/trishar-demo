# Eval results

Run 2026-11-28T14:46:47.838Z on 15 utterances (5 Telugu, 5 English, 5 mixed) plus 5 unseen phrasings written after the rules and 12 date-filter phrasings (today, tomorrow, overdue, this week; Telugu, English, mixed). A row passes when the intent, date, time and language are right **and** the reply follows the speech rules (Telugu names in Telugu script, the day and time in the spoken line, saved only after yes).

| Path | Pass (15) | Telugu | English | Mixed | Unseen | Filters | p50 time |
|---|---|---|---|---|---|---|---|
| App (quick rules, then Claude) | 15/15 (100%) | 5/5 | 5/5 | 5/5 | 5/5 | 12/12 | 1 ms |
| Claude only | 15/15 (100%) | 5/5 | 5/5 | 5/5 | 5/5 | 12/12 | 1235 ms |
| Quick rules only (demo mode) | 15/15 (100%) | 5/5 | 5/5 | 5/5 | 0/5 | 12/12 | 0 ms |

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
