import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { afterWake, clock, fast, neutral, plainYes, rules } from "../src/core/intent.ts";
import { istDate, respond, switchFor, type Customer, type Intent, type Reminder, type Session } from "../src/core/flow.ts";
import { level, LEVELS } from "../src/core/guard.ts";
import { oneWord, spokenWhen } from "../src/core/mouth.ts";

const customers: Customer[] = JSON.parse(readFileSync("data/customers.json", "utf8"));
// Saturday 28 Nov 2026, 11:00 India time.
const now = new Date("2026-11-28T05:30:00Z");
const tomorrow10 = new Date("2026-11-29T04:30:00Z");

test("sample data has 20 customers, 5 with pending follow-ups", () => {
  assert.equal(customers.length, 20);
  assert.equal(customers.filter((c) => c.followUp).length, 5);
});

test("India date rolls over at IST midnight, not UTC", () => {
  assert.equal(istDate(new Date("2026-11-28T18:29:00Z")), "2026-11-28");
  assert.equal(istDate(new Date("2026-11-28T18:31:00Z")), "2026-11-29");
});

test("the voice gets the day and time with digits, for Sarvam to read", () => {
  assert.equal(spokenWhen(tomorrow10, now, "te"), "రేపు ఉదయం 10 గంటలకు");
  assert.equal(spokenWhen(tomorrow10, now, "en"), "tomorrow at 10 AM");
  assert.equal(spokenWhen(new Date("2026-11-29T11:00:00Z"), now, "te"), "రేపు సాయంత్రం 4:30 కి");
  assert.equal(spokenWhen(new Date("2026-11-29T10:35:00Z"), now, "en"), "tomorrow at 4:05 PM");
  assert.equal(spokenWhen(new Date("2026-12-01T04:30:00Z"), now, "te"), "1 డిసెంబర్, మంగళవారం ఉదయం 10 గంటలకు");
  assert.equal(spokenWhen(new Date("2026-12-01T04:30:00Z"), now, "en"), "on Tuesday, 1 December at 10 AM");
});

test("demo rules read English, Telugu and mixed speech", () => {
  assert.deepEqual(rules("Which customer has pending follow?", now), { intent: "list_pending", date: null, time: null, lang: "en", range: "all" });
  assert.equal(rules("Pending follow-ups ఎవరికి ఉన్నాయి?", now).lang, "te");
  assert.deepEqual(rules("Set reminder for them tomorrow at 10 am", now), { intent: "set_reminder", date: "2026-11-29", time: "10:00", lang: "en", range: "all" });
  assert.deepEqual(rules("రేపు సాయంత్రం 4 కి reminder పెట్టు", now), { intent: "set_reminder", date: "2026-11-29", time: "16:00", lang: "te", range: "all" });
  // Speech-to-text writes digits and English words in Telugu script.
  assert.equal(rules("రేపు ఉదయం 10:00 AM-కు రిమైండర్ పెట్టు", now).time, "10:00");
  // Heard this way by auto-detect speech-to-text; once read as "confirm" because of పెట్టు.
  assert.equal(fast("రేపు మార్నింగ్ 10కి రిమైండర్ పెట్టు.", now)?.intent, "set_reminder");
  assert.equal(rules("repu udayam padi gantalaki reminder pettu", now).time, "10:00");
  assert.equal(rules("రేపు పదిన్నరకు reminder", now).time, "10:30");
  assert.deepEqual(rules("వాళ్ళందరికీ రేపు సాయంత్రం 5 గంటలకు రిమైండ్ చెయ్యి", now), { intent: "set_reminder", date: "2026-11-29", time: "17:00", lang: "te", range: "all" });
  assert.equal(rules("సరే, సేవ్ చేయి", now).intent, "confirm");
  for (const yes of ["yes", "Avunu", "సరే", "ok save it"]) assert.equal(rules(yes, now).intent, "confirm", yes);
  for (const no of ["no", "vaddu", "వద్దు", "cancel"]) assert.equal(rules(no, now).intent, "cancel", no);
});

test("clock reads shop-hour times and ignores numbers that are not times", () => {
  assert.equal(clock("at 10"), "10:00");
  assert.equal(clock("at 4"), "16:00");
  assert.equal(clock("10:30 pm"), "22:30");
  assert.equal(clock("12 am"), "00:00");
  assert.equal(clock("29 november at 9 am"), "09:00");
  assert.equal(clock("one customer"), null);
  assert.equal(clock("no time here"), null);
});

test("fast path answers only clear phrases; the rest goes to Claude", () => {
  assert.equal(fast("yes", now)?.intent, "confirm");
  assert.equal(fast("no wait", now)?.intent, "cancel");
  assert.equal(fast("Set reminder for them tomorrow at 10 am", now)?.time, "10:00");
  assert.equal(fast("which customers have pending follow-ups", now)?.intent, "list_pending");
  assert.equal(fast("don't set a reminder tomorrow at 10", now), null, "a negation is never guessed");
  assert.equal(fast("set a reminder for them", now), null, "no time: ask Claude");
  assert.equal(fast("yes but make it 11 instead", now), null);
  assert.equal(fast("what's the weather", now), null);
  assert.ok(neutral("ok") && neutral("Yes please") && !neutral("avunu"));
});

test("the voice says ERIX and ECODrIx as one word, never letter by letter", () => {
  assert.equal(oneWord("ERIX is already connected. ECODrIx made it.", "en"), "Erix is already connected. Ecodrix made it.");
  assert.equal(oneWord("ERIX connect చేయండి", "te"), "ఎరిక్స్ connect చేయండి");
  assert.equal(oneWord("Erixon and PERIX stay", "en"), "Erixon and PERIX stay", "only the whole name");
});

test("undo as speech-to-text writes it ('Andu') is an undo; 'andu' inside a request is not", () => {
  for (const said of ["Andu", "Trishar Andu. Andu.", "Andu. Trisha Andu.", "undu please"]) {
    assert.equal(rules(said, now).intent, "undo", said);
  }
  assert.notEqual(rules("andulo Ravi reminder undaa", now).intent, "undo");
});

test("'Yes, make a call' is a yes to a call read-back, and only to a call", () => {
  // 13 Dec 2026, 11:26: each of these was answered "Please say yes or no".
  for (const said of ["Yes, make a call", "Yes. Yes, make a call.", "Make a call, yes.", "Yes, call.", "Okay, place the call"]) {
    assert.equal(plainYes(said, "call"), true, said);
  }
  assert.equal(plainYes("Yes, make a call", "whatsapp"), false, "a call word is not a yes to a WhatsApp");
  assert.equal(plainYes("Yes, send a message", "whatsapp"), true);
  assert.equal(plainYes("Yes, make a call to Asha", "call"), false, "another name is a new wish, not a yes");
});

test("a permission that is off is named as the ERIX card names it", () => {
  assert.equal(switchFor("erix_connect_whatsapp_send", "en"), "Send WhatsApp messages");
  assert.equal(switchFor("erix_connect_voice_start_call", "en"), "Place phone calls");
  assert.equal(switchFor("erix_crm_notes_add", "te"), "notes రాయడం, stages మార్చడం");
  assert.equal(switchFor("erix_crm_contacts_move_stage", "en"), "Add notes, move stages");
  assert.equal(switchFor("erix_crm_followups_due", "en"), "Read leads and follow-ups");
  assert.equal(switchFor("erix", "en"), "", "an unknown tool gets the general line");
});

test("'can you hear me' is answered at once by the rules, in the owner's language", () => {
  for (const said of ["Can you hear me?", "can you hear me or not", "Are you there?", "Hello", "Vintunnava?", "నేను చెప్పేది వినిపిస్తుందా?"]) {
    assert.equal(fast(said, now)?.intent, "hello", said);
  }
  for (const said of ["Hello, who has pending follow-ups?", "Hi Ravi ki message pampu", "hello can you tell me what the weather will be like tomorrow"]) {
    assert.notEqual(fast(said, now)?.intent, "hello", `${said}: a real request is not a hello`);
  }
  const none = () => {};
  assert.match(respond(rules("Can you hear me?", now), {}, now, customers, none).display, /hear you|listening/);
  assert.match(respond(rules("Vintunnava?", now), {}, now, customers, none).display, /వింటున్నాను/);
  const waiting: Session = {};
  respond(rules("who has pending follow-ups", now), waiting, now, customers, none);
  respond(rules("Set reminder for them tomorrow at 10 am", now), waiting, now, customers, none);
  assert.ok(waiting.proposal, "the reminder waits for its yes");
  const again = respond(rules("are you there", now), waiting, now, customers, none).display;
  assert.match(again, /hear you|listening/);
  assert.match(again, /yes or no|yes to save/, "a reminder waiting for its yes is asked about again");
  assert.ok(waiting.proposal, "and it is still waiting");
});

test("fast path leaves a request for ERIX alone, even with a list or reminder word in it", () => {
  for (const said of [
    "Ravi ki follow-up kosam call cheyyi",
    "Ravi ki follow up message pampu",
    "Asha follow-up note add cheyyi",
    "Ravi pending payment gurinchi WhatsApp pampu",
    "Ravi ki repu 10 ki appointment reminder call cheyyi",
    "రవికి రేపు 10 గంటలకు visit ఉందని రిమైండర్ మెసేజ్ పంపు",
  ]) {
    assert.equal(fast(said, now), null, said);
  }
  assert.equal(fast("Pending follow-ups evariki unnayi", now)?.intent, "list_pending", "Trishar's own list stays quick");
  assert.equal(fast("valla gurinchi repu udayam 10 ki gurthu cheyyi", now)?.intent, "set_reminder", "and so does its own reminder");
});

const ask = (intent: Intent["intent"], extra: Partial<Intent> = {}): Intent => ({ intent, date: null, time: null, lang: "en", ...extra });

test("full flow: nothing is saved until the owner says yes", () => {
  const s: Session = {};
  const saved: Reminder[] = [];
  const save = (r: Reminder[]) => saved.push(...r);

  const list = respond(ask("list_pending"), s, now, customers, save);
  assert.match(list.display, /Ramesh, Lakshmi, Venkatesh, Sunitha and Prasad/);
  assert.match(list.display, /5/);
  assert.equal(list.speech, list.display, "no date in it: the voice reads the screen line");

  const readBack = respond(ask("set_reminder", { date: "2026-11-29", time: "10:00" }), s, now, customers, save);
  assert.match(readBack.display, /tomorrow \(Sun, 29 Nov\), 10:00 am/);
  assert.match(readBack.speech, /tomorrow at 10 AM/);
  assert.equal(saved.length, 0);

  assert.match(respond(ask("unknown"), s, now, customers, save).display, /yes/);
  assert.equal(saved.length, 0);

  assert.match(respond(ask("confirm"), s, now, customers, save).display, /^Done\./);
  assert.equal(saved.length, 5);
  assert.ok(saved.every((r) => r.at === tomorrow10.toISOString()));

  assert.match(respond(ask("confirm"), s, now, customers, save).display, /[Nn]othing/);
  assert.equal(saved.length, 5, "saying yes twice saves once");
});

test("Guard's table: only an action with an undo runs at once; customers, other apps, money and anything new wait for a yes", () => {
  assert.equal(level("reminder"), "ALLOW");
  for (const action of ["whatsapp", "call", "stage", "note", "payment", "something_new"]) assert.equal(level(action), "ASK_APPROVAL", action);
  for (const [action, l] of Object.entries(LEVELS)) assert.ok(l.decision !== "ALLOW" || l.undo, `${action} runs at once only with an undo`);
  assert.throws(() => Object.assign(LEVELS.whatsapp, { decision: "ALLOW" }), TypeError, "no code can move a row while Trishar runs");
  assert.equal(level("whatsapp"), "ASK_APPROVAL");

  // With Guard's ALLOW the flow saves at once and names who and when; without it, it reads back.
  const saved: Reminder[] = [];
  const s: Session = {};
  const now_ = respond(ask("set_reminder", { date: "2026-11-29", time: "10:00" }), s, now, customers, (r) => saved.push(...r), { atOnce: true });
  assert.equal(saved.length, 5);
  assert.equal(s.proposal, undefined);
  assert.match(now_.display, /Ramesh.+tomorrow.+Say undo/);
  const asked = respond(ask("set_reminder", { date: "2026-11-29", time: "10:00" }), {}, now, customers, (r) => saved.push(...r));
  assert.equal(saved.length, 5, "the default still waits for a yes");
  assert.match(asked.display, /\?$/);
});

test("wake word: the request after it, in the ways speech-to-text writes the name; nothing without it", () => {
  assert.equal(afterWake("Trishar, which customers have pending follow-ups?"), "which customers have pending follow-ups?");
  assert.equal(afterWake("Hey Trisha set reminder for them tomorrow at 10 am"), "set reminder for them tomorrow at 10 am");
  assert.equal(afterWake("ok trishar undo it"), "undo it");
  assert.equal(afterWake("త్రిషా pending follow-ups ఎవరికి ఉన్నాయి"), "pending follow-ups ఎవరికి ఉన్నాయి");
  assert.equal(afterWake("त्रिशा, कल दस बजे याद दिलाना"), "कल दस बजे याद दिलाना");
  assert.equal(afterWake("Trishar."), "", "only the name");
  for (const room of ["which customers have pending follow-ups", "Trishala came yesterday", "I told Trishar's brother", "please call Trisha tomorrow", ""]) {
    assert.equal(afterWake(room), null, room);
  }
});

test("saved reminders: every fact is read from the saved list; a remove request removes nothing yet", () => {
  // As heard in the founder's test: these were sent to ERIX's model, which said a saved reminder did not exist.
  for (const said of ["Please remove that Dhanesh reminder for tomorrow", "Remove Dhanesh reminder for tomorrow", "Can you show the reminders for tomorrow?", "Dhanesh reminder undi aa?", "Dhanesh reminder teeseyyi"]) {
    assert.equal(fast(said, now)?.intent, "reminders", said);
  }
  assert.equal(rules("Remove Dhanesh reminder for tomorrow", now).remove, true);
  assert.equal(rules("Can you show the reminders for tomorrow?", now).remove, false);
  assert.equal(rules("Can you show the reminders for tomorrow?", now).date, "2026-11-29");
  for (const said of ["Set reminder for them tomorrow at 10 am", "remind me about them tomorrow at 10", "Set a reminder, what time is free tomorrow?"]) {
    assert.equal(rules(said, now).intent, "set_reminder", said);
  }

  const tomorrow10 = "2026-11-29T04:30:00.000Z";
  const saved: Reminder[] = [
    { id: "a", customerId: "erix-1", customerName: "Dhanesh", at: tomorrow10, createdAt: "" },
    { id: "b", customerId: "erix-1", customerName: "Dhanesh", at: tomorrow10, createdAt: "" },
    { id: "c", customerId: "c01", customerName: "Ramesh", at: "2026-11-30T04:30:00.000Z", createdAt: "" },
  ];
  const answer = (said: string, list: Reminder[] | undefined = saved) =>
    respond(rules(said, now), {}, now, customers, () => assert.fail("nothing is saved"), { rng: () => 0, saved: list, said, remove: () => assert.fail("nothing is removed") }).display;

  const removeAsked = answer("Please remove that Dhanesh reminder for tomorrow");
  assert.match(removeAsked, /^I checked: 2 saved reminders\. Dhanesh, tomorrow .+10:00 am, twice\./);
  assert.match(removeAsked, /nothing was removed/);
  assert.doesNotMatch(removeAsked, /Ramesh/);
  assert.match(answer("Can you show the reminders for tomorrow?"), /2 saved reminders\. Dhanesh/, "a day and no name: that day's reminders");
  assert.match(answer("show my reminders"), /3 saved reminders\. Dhanesh, .+; Ramesh, /);
  assert.match(answer("Lakshmi reminder undaa?"), /చూశాను\. లక్ష్మి కి ఏ reminder save అయి లేదు/, "a known name with none: said as checked, in Telugu");
  assert.match(answer("Is there a Lakshmi reminder?"), /no saved reminder for Lakshmi/i);
  assert.match(answer("show the reminders for tomorrow", []), /no saved reminder tomorrow/i);
  const unread = respond(rules("show the reminders for tomorrow", now), {}, now, customers, () => {}, { saved: undefined, said: "show the reminders for tomorrow" });
  assert.match(unread.display, /couldn't read/, "an unreadable list is never taken as empty");
});

test("set reminder by name: only that person; a name that matches nobody saves nothing; the same time is never saved twice", () => {
  const saveFor = (said: string, saved: Reminder[] = []) => {
    let rows: Reminder[] = [];
    const reply = respond(rules(said, now), {}, now, customers, (r) => (rows = r), { atOnce: true, rng: () => 0, said, saved });
    return { names: rows.map((r) => r.customerName), display: reply.display, rows };
  };
  // As heard in the founder's test: this saved for five other customers and not for Ravi.
  const ravi = saveFor("Set reminder for Ravi tomorrow at 10 am");
  assert.deepEqual(ravi.names, ["Ravi"]);
  assert.match(ravi.display, /Ravi, tomorrow .+10:00 am/);
  assert.deepEqual(saveFor("Ravi ki repu 10 gantalaki reminder pettu").names, ["Ravi"]);
  assert.deepEqual(saveFor("రవి కి రేపు 10 గంటలకి reminder పెట్టు").names, ["Ravi"]);
  const nobody = saveFor("Set reminder for Dhanesh tomorrow at 10 am");
  assert.deepEqual(nobody.names, [], "a name that matches no customer saves nothing, never everyone");
  assert.match(nobody.display, /couldn't find Dhanesh/);
  assert.equal(saveFor("Set reminder for them tomorrow at 10 am").names.length, 5, "no name: everyone due, as before");
  const again = saveFor("Set reminder for Ravi tomorrow at 10 am", ravi.rows);
  assert.deepEqual(again.names, [], "already saved: not saved twice");
  assert.match(again.display, /^Ravi already has a reminder tomorrow .+10:00 am\. Nothing new was saved\./);
});

test("remove by voice: the named person's reminders for that day go at once, the count and day are said, and undo puts them back", () => {
  const today6pm = "2026-11-28T12:30:00.000Z";
  let kept: Reminder[] = [
    { id: "a", customerId: "erix-1", customerName: "Dhanesh", at: today6pm, createdAt: "" },
    { id: "b", customerId: "erix-1", customerName: "Dhanesh", at: today6pm, createdAt: "" },
    { id: "c", customerId: "erix-1", customerName: "Dhanesh", at: "2026-11-29T04:30:00.000Z", createdAt: "" },
    { id: "d", customerId: "c01", customerName: "Ramesh", at: today6pm, createdAt: "" },
  ];
  const s: Session = {};
  const drop = (ids: string[]) => {
    const gone = kept.filter((r) => ids.includes(r.id));
    kept = kept.filter((r) => !ids.includes(r.id));
    return gone;
  };
  const restore = (rows: Reminder[]) => kept.push(...rows);
  const turn = (said: string) =>
    respond(fast(said, now) ?? rules(said, now), s, now, customers, () => assert.fail("nothing is saved"), {
      rng: () => 0, saved: [...kept], said, drop, restore, remove: () => assert.fail("a removal is put back, never removed again"),
    }).display;
  const ids = () => kept.map((r) => r.id).sort();

  assert.match(turn("Remove Dhanesh reminder for today"), /^Removed 2 reminders: Dhanesh, today .+6:00 pm, twice\. Say undo to bring them back\./);
  assert.deepEqual(ids(), ["c", "d"], "only Dhanesh's two for today; tomorrow's and Ramesh's stay");
  assert.match(turn("undo"), /brought back the reminders for Dhanesh/);
  assert.deepEqual(ids(), ["a", "b", "c", "d"]);
  assert.match(turn("undo"), /[Nn]othing/, "a second undo does nothing");

  assert.match(turn("remove the reminders for today"), /Nothing was removed\. Tell me whose/, "no name: the list is never emptied");
  assert.match(turn("Remove Lakshmi reminder for today"), /no saved reminder for Lakshmi/i, "a name with none: said as checked");
  assert.equal(kept.length, 4);
});

test("move by voice: the named person's reminder gets the new time at once, both times are said, and undo puts the old time back", () => {
  assert.deepEqual(rules("Move Ravi's reminder to 4 pm", now).to, { date: null, time: "16:00" });
  const both = rules("Reschedule Ravi from tomorrow 10 am to day after tomorrow 11 am", now);
  assert.deepEqual([both.intent, both.date, both.time, both.to], ["reminders", "2026-11-29", "10:00", { date: "2026-11-30", time: "11:00" }]);
  assert.deepEqual(fast("Ravi reminder ni repu 4 ki maarchu", now)?.to, { date: "2026-11-29", time: "16:00" }, "Telugu, no 'to': the whole sentence is the new time");
  assert.equal(rules("Set reminder for Ravi tomorrow at 10 am", now).intent, "set_reminder");
  assert.notEqual(rules("Move Asha to the won stage", now).intent, "reminders", "an ERIX stage move is not a reminder");

  const tomorrow10 = "2026-11-29T04:30:00.000Z";
  let kept: Reminder[] = [
    { id: "a", customerId: "c09", customerName: "Ravi", at: tomorrow10, createdAt: "" },
    { id: "b", customerId: "c01", customerName: "Ramesh", at: tomorrow10, createdAt: "" },
  ];
  const s: Session = {};
  const put = (rows: Reminder[]) => {
    const before = kept.filter((r) => rows.some((x) => x.id === r.id));
    kept = kept.map((r) => rows.find((x) => x.id === r.id) ?? r);
    return before;
  };
  const turn = (said: string) =>
    respond(fast(said, now) ?? rules(said, now), s, now, customers, (r) => kept.push(...r), { rng: () => 0, atOnce: true, saved: [...kept], said, move: put, restore: put }).display;
  const at = (id: string) => kept.find((r) => r.id === id)!.at;

  assert.match(turn("Move Ravi's reminder to 4 pm"), /^Moved the reminder for Ravi from tomorrow .+10:00 am to tomorrow .+4:00 pm\. Say undo to put it back\./);
  assert.equal(at("a"), "2026-11-29T10:30:00.000Z");
  assert.equal(at("b"), tomorrow10, "Ramesh's stays");
  assert.match(turn("undo"), /old time is back for Ravi/);
  assert.equal(at("a"), tomorrow10);

  assert.match(turn("move the reminder to 4 pm"), /^Nothing was changed\. Tell me whose/, "no name: nothing moves");
  assert.match(turn("move Ravi's reminder"), /^Nothing was changed\. To what day or time/);
  assert.match(turn("Move Ravi's reminder to today 9 am"), /already gone/);
  assert.equal(at("a"), tomorrow10);

  // A new reminder for Ravi at another time: asks to move the one he has, never a second one silently.
  assert.match(turn("Set reminder for Ravi tomorrow at 5 pm"), /^Ravi already has a reminder tomorrow .+10:00 am\. Shall I move it to tomorrow .+5:00 pm\?/);
  assert.equal(kept.length, 2, "nothing new saved yet");
  assert.match(turn("yes"), /^Moved the reminder for Ravi/);
  assert.equal(at("a"), "2026-11-29T11:30:00.000Z");
  assert.equal(kept.length, 2);
});

test("undo: only the last save, once, within five minutes; only a whole phrase, in any of its forms", () => {
  for (const said of [
    "undo", "Undo cheyyi", "undo karo", "undo pannu", "venakki teesuko", "వెనక్కి తీసుకో", "wapas lo", "वापस लो", "take it back",
    // The owner's own words around the undo word, as heard in testing.
    "please undo it", "make it undo it", "make it undo", "can you undo that", "undo the last reminder", "please take it back", "undo karo please", "wapas le lo please",
    // "okay" first was read as a yes before; it must be undo, never a confirm.
    "okay undo it", "Okay, undo it.", "ok make it undo", "Trisha undo it",
  ]) {
    assert.equal(fast(said, now)?.intent, "undo", said);
  }
  for (const said of ["undo the reminder for Ravi tomorrow", "I don't want to undo anything today"]) assert.notEqual(rules(said, now).intent, "undo", said);

  const saveAndUndo = (later: number) => {
    const s: Session = {};
    let kept: Reminder[] = [{ id: "old", customerId: "c0", customerName: "Kept", at: "", createdAt: "" }];
    const save = (r: Reminder[]) => kept.push(...r);
    const remove = (ids: string[]) => (kept = kept.filter((r) => !ids.includes(r.id)));
    respond(ask("set_reminder", { date: "2026-11-29", time: "10:00" }), s, now, customers, save);
    respond(ask("confirm"), s, now, customers, save);
    assert.match(respond(ask("confirm"), s, now, customers, save).display, /[Nn]othing/);
    return { kept: () => kept, undo: () => respond(ask("undo"), s, new Date(now.getTime() + later), customers, save, { remove }) };
  };
  const soon = saveAndUndo(60_000);
  assert.equal(soon.kept().length, 6);
  assert.match(soon.undo().display, /taken back/i);
  assert.deepEqual(soon.kept().map((r) => r.id), ["old"], "the last save is gone; what was there before stays");
  assert.match(soon.undo().display, /nothing/i, "a second undo removes nothing");

  const late = saveAndUndo(6 * 60_000);
  assert.match(late.undo().display, /nothing/i);
  assert.equal(late.kept().length, 6, "after five minutes the reminders stay");
  assert.match(respond(ask("undo"), {}, now, customers, () => {}).display, /nothing/i, "nothing saved, nothing to undo");
});

test("Telugu speech: Telugu script names, and the time as Sarvam should read it", () => {
  for (let i = 0; i < 6; i++) {
    const s: Session = {};
    const read = respond(ask("set_reminder", { date: "2026-11-29", time: "10:00", lang: "te" }), s, now, customers, () => {}, { rng: () => i / 6 });
    assert.match(read.speech, /రమేష్/);
    assert.doesNotMatch(read.speech, /Ramesh/);
    assert.match(read.speech, /రేపు ఉదయం 10 గంటలకు/);
    assert.match(read.display, /10:00/);
    const list = respond(ask("list_pending", { lang: "te" }), s, now, customers, () => {}, { rng: () => i / 6 });
    assert.doesNotMatch(list.speech, /Ramesh/);
  }
});

test("date filters: tomorrow lists only Sunitha, and 'them' then means only her", () => {
  const listed = (range: Intent["range"], lang: Intent["lang"] = "en") => {
    const s: Session = {};
    const r = respond(ask("list_pending", { range, lang }), s, now, customers, () => {}, { rng: () => 0 });
    return { s, r, names: customers.filter((c) => s.listed?.includes(c.id)).map((c) => c.name) };
  };
  assert.deepEqual(listed("tomorrow").names, ["Sunitha"]);
  assert.deepEqual(listed("today").names, ["Lakshmi"]);
  assert.deepEqual(listed("overdue").names, ["Ramesh", "Venkatesh"]);
  assert.deepEqual(listed("week").names, ["Lakshmi", "Sunitha", "Prasad"]);
  assert.equal(listed("all").names.length, 5);
  assert.equal(listed(undefined).names.length, 5);
  assert.match(listed("tomorrow", "te").r.display, /^రేపు ఒక్కరికే follow-up ఉంది\. సునీత\.$/);
  assert.equal(rules("రేపటి ఫాలో అప్స్ ఏమున్నాయో", now).range, "tomorrow");
  // గడువు alone is "deadline": a deadline today is today, an expired one is overdue.
  assert.equal(rules("ఈరోజు గడువు ఉన్న ఫాలో అప్స్ ఏవి?", now).range, "today");
  assert.equal(rules("గడువు దాటిన ఫాలో అప్స్ ఏవి?", now).range, "overdue");

  const { s } = listed("tomorrow");
  const read = respond(ask("set_reminder", { date: "2026-11-29", time: "10:00" }), s, now, customers, () => {});
  assert.deepEqual(s.proposal?.customers.map((c) => c.name), ["Sunitha"]);
  assert.doesNotMatch(read.display, /Ramesh/);

  const empty: Session = {};
  const later = customers.map((c) => ({ ...c, dueInDays: 5 }));
  assert.match(respond(ask("list_pending", { range: "tomorrow" }), empty, now, later, () => {}).display, /^No|^Nothing/);
  // "Them" after an empty list: no one is reminded, and the reply is about that list.
  const them = respond(ask("set_reminder", { date: "2026-11-29", time: "10:00" }), empty, now, later, () => {});
  assert.match(them.display, /list was empty/);
  assert.equal(empty.proposal, undefined);
});

test("the same wording never plays twice in a row", () => {
  const s: Session = {};
  let prev = "";
  for (let i = 0; i < 12; i++) {
    const r = respond(ask("list_pending"), s, now, customers, () => {}, { rng: () => 0 }); // worst case: always picks the first
    assert.notEqual(r.speech, prev);
    prev = r.speech;
  }
});

test("cancel, past time, missing time and a failed save never save or say done", () => {
  const s: Session = {};
  const saved: Reminder[] = [];
  const save = (r: Reminder[]) => saved.push(...r);

  assert.match(respond(ask("confirm"), s, now, customers, save).display, /[Nn]othing/, "yes with nothing pending");
  respond(ask("set_reminder", { date: "2026-11-29", time: "10:00" }), s, now, customers, save);
  assert.match(respond(ask("cancel"), s, now, customers, save).display, /cancelled|didn't save/);
  assert.match(respond(ask("set_reminder", { date: "2026-11-28", time: "09:00" }), s, now, customers, save).display, /past|gone/);
  assert.match(respond(ask("set_reminder", { date: "2026-11-29" }), s, now, customers, save).display, /When|What day/);
  assert.equal(s.proposal, undefined);
  assert.equal(saved.length, 0);

  respond(ask("set_reminder", { date: "2026-11-29", time: "10:00" }), s, now, customers, save);
  assert.throws(() => respond(ask("confirm"), s, now, customers, () => { throw new Error("disk full"); }));
  assert.ok(s.proposal, "proposal kept so the owner can say yes again");
});
