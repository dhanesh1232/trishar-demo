import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { clock, rules } from "../src/brain.ts";
import { istDate, respond, type Customer, type Intent, type Reminder, type Session } from "../src/flow.ts";

const customers: Customer[] = JSON.parse(readFileSync("data/customers.json", "utf8"));
// Saturday 28 Nov 2026, 11:00 India time.
const now = new Date("2026-11-28T05:30:00Z");

test("sample data has 20 customers, 5 with pending follow-ups", () => {
  assert.equal(customers.length, 20);
  assert.equal(customers.filter((c) => c.followUp).length, 5);
});

test("India date rolls over at IST midnight, not UTC", () => {
  assert.equal(istDate(new Date("2026-11-28T18:29:00Z")), "2026-11-28");
  assert.equal(istDate(new Date("2026-11-28T18:31:00Z")), "2026-11-29");
});

test("demo rules read English, Telugu and mixed speech", () => {
  assert.deepEqual(rules("Which customer has pending follow?", now), { intent: "list_pending", date: null, time: null, lang: "en" });
  assert.equal(rules("Pending follow-ups ఎవరికి ఉన్నాయి?", now).lang, "te");
  assert.deepEqual(rules("Set reminder for them tomorrow at 10 am", now), {
    intent: "set_reminder", date: "2026-11-29", time: "10:00", lang: "en",
  });
  assert.deepEqual(rules("రేపు సాయంత్రం 4 కి reminder పెట్టు", now), {
    intent: "set_reminder", date: "2026-11-29", time: "16:00", lang: "te",
  });
  for (const yes of ["yes", "Avunu", "సరే", "ok save it"]) assert.equal(rules(yes, now).intent, "confirm", yes);
  for (const no of ["no", "vaddu", "వద్దు", "cancel"]) assert.equal(rules(no, now).intent, "cancel", no);
});

test("clock reads shop-hour times", () => {
  assert.equal(clock("at 10"), "10:00");
  assert.equal(clock("at 4"), "16:00");
  assert.equal(clock("10:30 pm"), "22:30");
  assert.equal(clock("12 am"), "00:00");
  assert.equal(clock("29 november at 9 am"), "09:00");
  assert.equal(clock("no time here"), null);
});

const ask = (intent: Intent["intent"], extra: Partial<Intent> = {}): Intent => ({ intent, date: null, time: null, lang: "en", ...extra });

test("full flow: nothing is saved until the owner says yes", () => {
  const s: Session = {};
  const saved: Reminder[] = [];
  const save = (r: Reminder[]) => saved.push(...r);

  assert.match(respond(ask("list_pending"), s, now, customers, save), /^5 customers have pending follow-ups: Ramesh, Lakshmi, Venkatesh, Sunitha and Prasad\.$/);

  const readBack = respond(ask("set_reminder", { date: "2026-11-29", time: "10:00" }), s, now, customers, save);
  assert.match(readBack, /Ramesh.*Prasad, on Sunday, 29 November \(tomorrow\) at 10:00 am\. Shall I save it\?/);
  assert.equal(saved.length, 0);

  assert.match(respond(ask("unknown"), s, now, customers, save), /say yes/);
  assert.equal(saved.length, 0);

  assert.equal(respond(ask("confirm"), s, now, customers, save), "Done. 5 reminders saved.");
  assert.equal(saved.length, 5);
  assert.ok(saved.every((r) => r.at === "2026-11-29T04:30:00.000Z"));

  assert.match(respond(ask("confirm"), s, now, customers, save), /nothing to confirm/);
  assert.equal(saved.length, 5);
});

test("Telugu read-back uses Telugu script and the relative day", () => {
  const s: Session = {};
  const reply = respond(ask("set_reminder", { date: "2026-11-29", time: "10:00", lang: "te" }), s, now, customers, () => {});
  assert.match(reply, /రమేష్.*రేపు, .*ఉదయం 10 గంటలకు/);
});

test("cancel, past time, missing time and a failed save never save or say done", () => {
  const s: Session = {};
  const saved: Reminder[] = [];
  const save = (r: Reminder[]) => saved.push(...r);

  respond(ask("set_reminder", { date: "2026-11-29", time: "10:00" }), s, now, customers, save);
  assert.match(respond(ask("cancel"), s, now, customers, save), /Nothing was saved/);
  assert.match(respond(ask("set_reminder", { date: "2026-11-28", time: "09:00" }), s, now, customers, save), /already passed/);
  assert.match(respond(ask("set_reminder", { date: "2026-11-29" }), s, now, customers, save), /When should I/);
  assert.equal(s.proposal, undefined);
  assert.equal(saved.length, 0);

  respond(ask("set_reminder", { date: "2026-11-29", time: "10:00" }), s, now, customers, save);
  assert.throws(() => respond(ask("confirm"), s, now, customers, () => { throw new Error("disk full"); }));
  assert.ok(s.proposal, "proposal kept so the owner can say yes again");
});
