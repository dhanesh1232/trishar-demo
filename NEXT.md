# Next, only if time is left

Do these after the current fixes are done. Not before.

## Memory, plan B: saved reminders into one Memory place

Today the saved reminders are read, saved and cleared inside the server file. Move only
those three into one Memory file, so the pipeline's Memory step has one home.

- Move: read reminders, add reminders (temp file, then rename), clear reminders on reset.
- Do not move: conversations, the activity log, the spend total, the ERIX sign-in.
- No change in what Trishar does or says. Same file on disk, same format.
- One commit. Linked tests: the reset tests and the save tests. Then the full `npm test`.
- Size: about 20 minutes, 6 places in the server file.

Later, as its own change: conversations (short memory). Risk: reset logic sits next to it.
