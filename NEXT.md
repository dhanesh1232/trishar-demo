# Next

## Tomorrow (13 Dec 2026), in this order

### 1. ERIX-off fixes first (about 2 hours)

Each is one commit with one test. Run the linked tests, then the full `npm test`, then the browser check.

- ERIX not connected and the owner asks for WhatsApp, a call, a note or a stage move: say
  "Connect ERIX first" in the owner's language, instead of the general help line. Nothing is sent. About 30 minutes.
- ERIX not connected: the follow-up list and the spoken answer say these are sample customers. About 20 minutes.
- ERIX says "too many requests" (429): say how many seconds to wait, from ERIX's own answer. About 15 minutes.
- A read (list, follow-ups) that times out: try once more. Never retry a write (WhatsApp, call, note, stage). About 30 minutes.
- Skip: keeping the last ERIX list on disk for when ERIX is off. It stores customer data on the laptop and the list goes stale.

### 2. Restyle: colours, font and spacing only

- Do not change the structure: same layout, same elements, same ids. The 18 browser checks must pass unchanged.
- Direction: emerald green as the main colour, in light and dark mode. Look up current emerald palettes
  and Indian-language font support before choosing (research first).
- Every text and button colour keeps readable contrast (WCAG AA). Telugu text must render well in the chosen font.
- Change only the colour, font and spacing values at the top of the page's style. Show before and after screenshots at 375 px and 1440 px.

## After the finale: data dashboard (laptop only)

Decided 12 Dec 2026: not for the finale. Build later, and open it only on the laptop that runs Trishar.

- Voice: "Trishar, dashboard chupinchu" opens it; "dashboard close cheyyi" ends it at once.
- What it shows: all customers, customers with a follow-up tomorrow, and customers ERIX marks as lost.
  "Lost" needs ERIX connected; sample customers have no status. Check how real ERIX names the lost status first.
- Session: a 32-byte random key, kept in server memory with a 15-minute expiry. No Redis. A server restart ends every session.
  After expiry the page clears itself and the link answers "expired".
- Data is read from ERIX when the page asks. Nothing is copied or stored. Phone numbers show the last 4 digits only.
- Page headers: no-store, no-referrer, noindex. The key stays out of server logs.
- Pipeline: Ears, Intent (rules first, then Claude), Mark (which lists), Guard (a read, so ALLOW;
  closing it is its undo), Strike (make the session, then read it back to verify), Memory (activity log), Mouth.
- Size: about 3 hours with tests.

## Only if time is left: Memory, plan B (saved reminders into one Memory place)

Today the saved reminders are read, saved and cleared inside the server file. Move only
those three into one Memory file, so the pipeline's Memory step has one home.

- Move: read reminders, add reminders (temp file, then rename), clear reminders on reset.
- Do not move: conversations, the activity log, the spend total, the ERIX sign-in.
- No change in what Trishar does or says. Same file on disk, same format.
- One commit. Linked tests: the reset tests and the save tests. Then the full `npm test`.
- Size: about 20 minutes, 6 places in the server file.

Later, as its own change: conversations (short memory). Risk: reset logic sits next to it.
