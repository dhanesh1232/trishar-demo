import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { clock, fast, neutral, rules } from "../src/brain.ts";
import { istDate, respond, type Customer, type Intent, type Reminder, type Session } from "../src/flow.ts";
import { spokenDay, spokenTime } from "../src/words.ts";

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

test("times and dates are spoken as words", () => {
  assert.equal(spokenTime(tomorrow10, "te"), "ఉదయం పది గంటలకు");
  assert.equal(spokenTime(tomorrow10, "en"), "ten in the morning");
  assert.equal(spokenTime(new Date("2026-11-29T11:00:00Z"), "te"), "సాయంత్రం నాలుగున్నరకు");
  assert.equal(spokenTime(new Date("2026-11-29T10:35:00Z"), "en"), "four oh five in the afternoon");
  assert.equal(spokenDay(tomorrow10, now, "te"), "రేపు");
  assert.equal(spokenDay(new Date("2026-12-01T04:30:00Z"), now, "te"), "మంగళవారం, ఒకటో తేదీ");
  assert.equal(spokenDay(new Date("2026-12-20T04:30:00Z"), now, "te"), "ఆదివారం, ఇరవయ్యో తేదీ");
  assert.equal(spokenDay(new Date("2026-12-01T04:30:00Z"), now, "en"), "on Tuesday, the first");
});

test("demo rules read English, Telugu and mixed speech", () => {
  assert.deepEqual(rules("Which customer has pending follow?", now), { intent: "list_pending", date: null, time: null, lang: "en" });
  assert.equal(rules("Pending follow-ups ఎవరికి ఉన్నాయి?", now).lang, "te");
  assert.deepEqual(rules("Set reminder for them tomorrow at 10 am", now), { intent: "set_reminder", date: "2026-11-29", time: "10:00", lang: "en" });
  assert.deepEqual(rules("రేపు సాయంత్రం 4 కి reminder పెట్టు", now), { intent: "set_reminder", date: "2026-11-29", time: "16:00", lang: "te" });
  // Speech-to-text writes digits and English words in Telugu script.
  assert.equal(rules("రేపు ఉదయం 10:00 AM-కు రిమైండర్ పెట్టు", now).time, "10:00");
  // Heard this way by auto-detect speech-to-text; once read as "confirm" because of పెట్టు.
  assert.equal(fast("రేపు మార్నింగ్ 10కి రిమైండర్ పెట్టు.", now)?.intent, "set_reminder");
  assert.equal(rules("repu udayam padi gantalaki reminder pettu", now).time, "10:00");
  assert.equal(rules("రేపు పదిన్నరకు reminder", now).time, "10:30");
  assert.deepEqual(rules("వాళ్ళందరికీ రేపు సాయంత్రం 5 గంటలకు రిమైండ్ చెయ్యి", now), { intent: "set_reminder", date: "2026-11-29", time: "17:00", lang: "te" });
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

const ask = (intent: Intent["intent"], extra: Partial<Intent> = {}): Intent => ({ intent, date: null, time: null, lang: "en", ...extra });
const hasDigit = /\d/;

test("full flow: nothing is saved until the owner says yes", () => {
  const s: Session = {};
  const saved: Reminder[] = [];
  const save = (r: Reminder[]) => saved.push(...r);

  const list = respond(ask("list_pending"), s, now, customers, save);
  assert.match(list.display, /Ramesh, Lakshmi, Venkatesh, Sunitha and Prasad/);
  assert.match(list.display, /5/);
  assert.match(list.speech, /five/i);

  const readBack = respond(ask("set_reminder", { date: "2026-11-29", time: "10:00" }), s, now, customers, save);
  assert.match(readBack.display, /tomorrow \(Sun, 29 Nov\), 10:00 am/);
  assert.match(readBack.speech, /tomorrow at ten in the morning/);
  assert.equal(saved.length, 0);

  assert.match(respond(ask("unknown"), s, now, customers, save).display, /yes/);
  assert.equal(saved.length, 0);

  assert.match(respond(ask("confirm"), s, now, customers, save).display, /^Done\./);
  assert.equal(saved.length, 5);
  assert.ok(saved.every((r) => r.at === tomorrow10.toISOString()));

  assert.match(respond(ask("confirm"), s, now, customers, save).display, /[Nn]othing/);
  assert.equal(saved.length, 5, "saying yes twice saves once");
});

test("Telugu speech: Telugu script names, words for numbers, no digits", () => {
  for (let i = 0; i < 6; i++) {
    const s: Session = {};
    const read = respond(ask("set_reminder", { date: "2026-11-29", time: "10:00", lang: "te" }), s, now, customers, () => {}, { rng: () => i / 6 });
    assert.match(read.speech, /రమేష్/);
    assert.doesNotMatch(read.speech, /Ramesh|\d/);
    assert.match(read.speech, /రేపు ఉదయం పది గంటలకు/);
    assert.match(read.display, /10:00/);
    const list = respond(ask("list_pending", { lang: "te" }), s, now, customers, () => {}, { rng: () => i / 6 });
    assert.doesNotMatch(list.speech, hasDigit);
  }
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
