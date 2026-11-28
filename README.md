# Trishar

A voice assistant demo for small Indian shop owners. It has one flow: ask which customers have pending follow-ups, set a reminder for them, confirm, done. The owner can speak Telugu, English, or a mix of both.

## Quick start

1. Install Docker with Compose v2.24 or newer. Check with `docker compose version`.
2. Optional: add API keys (see below). Without them the app starts in demo mode.
3. Run `docker compose up --build`.
4. Open http://localhost:3000.

To stop, press Ctrl+C or run `docker compose down`.

## API keys

Create a file named `.env` next to `docker-compose.yml`:

```
SARVAM_API_KEY=your-sarvam-key
ANTHROPIC_API_KEY=your-anthropic-key
```

Then restart with `docker compose up -d --force-recreate`.

- Get a Sarvam key at https://dashboard.sarvam.ai and an Anthropic key at https://console.anthropic.com.
- Keys belong only in `.env`. It is in `.gitignore`. Never commit it and never put keys in code.
- Either key can be left out. The app shows a banner for each missing key.

| Keys set | What happens |
|---|---|
| None | Demo mode. Type or tap the quick replies; keyword rules give sample replies. |
| Sarvam only | Voice works (microphone and spoken replies); keyword rules understand. |
| Anthropic only | Claude understands typed text; no voice. |
| Both | The full flow by voice. |

## The demo flow

1. Tap the microphone and ask "Which customer has pending follow-ups?" or "Pending follow-ups evariki unnayi?". Tap again to stop.
2. Trishar answers by voice and text with the 5 customers (out of 20 samples) who have a pending follow-up.
3. Say "Set reminder for them tomorrow at 10 am" or "రేపు ఉదయం 10 కి reminder పెట్టు".
4. Trishar reads back the names, day and time and asks you to confirm. Nothing is saved yet.
5. Say "yes" (or avunu, sare, ok) or tap **Yes, save**. Say "no" to cancel.
6. Trishar saves the reminders and says "Done." They appear under **Saved reminders**.

"Tomorrow" and all times use India time (IST).

## How it works

- `src/server.ts`: Hono server for the page and the API (`/api/turn`, `/api/status`, `/api/reminders`).
- `src/sarvam.ts`: Sarvam speech. Saaras v4 speech-to-text in `codemix` mode for `te-IN`; Bulbul v4 Flash text-to-speech with the `kavitha_te_conversation` voice.
- `src/brain.ts`: Claude Haiku 5.5 turns what was said into an intent (list, set reminder, yes, no) plus date and time. Keyword rules take over when there is no key or the call fails, and the page says so.
- `src/flow.ts`: builds every reply from the data, so the read-back always matches what is saved. Reminders are saved only after a yes.
- `public/index.html`: one mobile-first page.
- `data/customers.json`: 20 made-up customers.
- Reminders are stored in `store/reminders.json` on the Docker volume `store`. Run `docker compose down -v` to clear them.

## Tests

Needs Node 24:

```
npm install
npm test
```

## Using it on a phone

Browsers allow the microphone only on https or localhost. Over your Wi-Fi address (http://192.168.x.x:3000) typing works but the microphone does not. For a phone demo, run an HTTPS tunnel such as `cloudflared tunnel --url http://localhost:3000` and open the https address it prints. Anyone with that address can use the app and your API credits, so stop the tunnel after the demo.

## Privacy

Voice clips are sent to Sarvam and the text is sent to Anthropic. The demo uses made-up customers only. Do not load real customer data without a DPDP review.

## Limits

- One shop, no login. Conversations are kept in memory and reset when the server restarts.
- Reminders are saved, not sent. There is no WhatsApp or SMS.
- A recording stops after 15 seconds.
