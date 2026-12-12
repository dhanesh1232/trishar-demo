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

### 3. Low priority, after 1 and 2: reminders by voice, and leads

Found by the founder's voice tests on 12 and 13 Dec 2026.

- First of these (a wrong fact): after a reload, "please remove that Dhanesh reminder for tomorrow" got
  "I did not save a reminder for Dhanesh", but the reminder was saved. No fixed reply says that: ERIX's model
  made it up, because it cannot read Trishar's reminders. Rule: Trishar never states a fact it has not checked.
  Fix: reminder phrases stay in Trishar's own flow, which reads the saved reminders; ERIX's model is told it
  cannot see them. About 45 minutes.
- "Show the reminders for tomorrow" by voice is not understood ("tell me again"). Add a "list reminders" request
  with a day filter, read from the saved reminders. About 45 minutes.
- "Remove Dhanesh reminder for tomorrow" only works as "undo", for the last save, within 5 minutes. Add removing
  a saved reminder by name and day, of any age and after a reload. Removed at once and verified by reading back;
  "undo" brings it back (Guard: an action at once needs an undo). About 1 hour.
- Day words: weekday names ("Monday", "somavaram") are not understood, only today, tomorrow and day after.
  A reminder set on Saturday for Monday must be found on Sunday as "tomorrow". About 30 minutes.
- "Send WhatsApp" asked back something like "Show WhatsApp?". Repeat the test, read the activity log, and fix
  the read-back wording. About 30 minutes, after the cause is known.
- Founder's rule, 13 Dec 2026: in another app (ERIX), a non-sensitive action runs at once, without a yes.
  Guard's table keeps one test for "non-sensitive": the customer sees nothing, no money moves, and Trishar
  can undo it with an ERIX tool. An action that fails any of the three still waits for a yes.
  - Setting a follow-up date in ERIX (crm_followups_set) passes: undo sets the old date back.
  - Adding a lead (crm_contacts_create) has no undo: ERIX has no tool to delete or archive a lead
    (checked 13 Dec 2026 in Trishar's tool list and in the ERIX code). Decided 13 Dec 2026: a new lead
    in ERIX waits for one yes, after the number check: "Dhanesh, 98787 45543. Save in ERIX?" Also check
    that a new lead in ERIX does not start an automatic WhatsApp to the customer.
  - A note still waits for a yes: ERIX cannot delete a note. A stage move still waits: it may start ERIX automations.
- New request: "Trishar, add Dhanesh lead with this number". Needs a decision before building:
  - Adding a lead in ERIX is a change in another app. See the rule above for when it runs at once.
    ERIX lists crm_contacts_create, but Trishar does not use it yet.
  - The number is checked before anything is saved, in code, not by the model: an Indian mobile has
    10 digits and starts with 6 to 9. "+91", a leading 0, spaces and dashes are removed first; digits said
    as words or in Telugu or Hindi script are turned into numbers.
  - A wrong number is never saved. Trishar keeps the name and asks only for the number again:
    "Boss, that mobile number looks wrong. Can you say it again?" After two wrong tries it stops and asks
    the owner to type the number. "9878745543210" has 13 digits and is refused this way.
  - The activity log and the screen show only the last 4 digits of the number.
  - Founder's rule, 13 Dec 2026: when the other app cannot do it (ERIX not connected, the tool switched
    off, or no such tool), Trishar saves it in its own memory instead and says so plainly:
    "ERIX doesn't allow this right now, so I saved it in Trishar's memory." No work on the ERIX platform
    for this.
    - Only things that are records: a lead (name and number), a note, a follow-up date. A WhatsApp or a
      call cannot be "saved": Trishar says nothing was sent, and offers a reminder to do it later.
    - Trishar never says "saved in ERIX" for these. The screen marks them "In Trishar memory".
    - Saved at once (Trishar's own record, so Guard allows it) and verified by reading back; "undo" and
      "remove Dhanesh lead" delete it; Reset demo clears it. The number check above runs first.
    - Nothing is copied to ERIX later by itself. Moving it to ERIX later is a change in another app and
      waits for a yes.
    - Privacy: customer names and phone numbers stay on the laptop, in one file readable only by its owner.
      The activity log and the screen show only the last 4 digits.
    - About 2 hours with tests, built on Memory plan B below.
  - About 2 to 3 hours with tests.
- Memory across sessions: what was said and done before a reload is kept (activity, reminders), so an old
  reminder can be found, removed, or used again. This joins Memory plan B below. About 1 to 2 hours.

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
