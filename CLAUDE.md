# Trishar demo

Tests use Node's own runner (`node --test`), not bun.

gstack:verify: npm test

# How to work with me (Dhanesh)
- I am not a developer. Use very simple English, short sentences, no jargon.
- Work yourself in this session. Do not start sub-agents or background agents.
- Work in this repo folder on a branch. No git worktrees. Never touch master.
- One small change at a time. One commit per change. Keep all tests passing.
- Never put API keys in code, logs or commits. Never commit .env.

## Trishar pipeline (every command must follow it, no shortcuts)
Ears -> Intent -> Mark -> Guard -> Strike -> Memory -> Mouth.
Brain = rules first, AI only as fallback.
Guard decides in code: ALLOW, DENY, ASK_APPROVAL, ASK_INFO.
Strike states: requested, done, verified. Never say "done" without checking.
Simulated actions are labelled "simulated", never "sent".

## Every change
Before: WHAT (1 line) / WHY (which bug or judging points) / WHERE (file:function) / RISK. Wait for my OK.
After: CHANGED (files) / LINKED (who uses them) / TESTED (changed + linked tests, then full npm test) / VOICE TEST (1 sentence I should say) / RESULT (pass or fail).
Max 8 lines. Show code only if I ask.

## How to reply to me
- Explain in simple Tenglish (Telugu in English letters) with one real example from a kirana shop owner.
- No file names or code words unless I ask.
- End every reply with: MY DECISION: one question, options A and B, and which one you recommend and why in one line.
- If nothing needs my decision, end with: NEXT: what you will do. Say OK to go.