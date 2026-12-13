// The one Trishar flow: list pending follow-ups, save a reminder (at once when Guard's table
// allows it, else after a read-back and the owner's yes), and take the last save back on "undo".
// Replies are built here from data, never written by the model, so they match what gets saved.
import { randomUUID } from "node:crypto";
import { shownWhen, spokenWhen } from "./mouth.ts";

export type Lang = "te" | "en";
export type Range = "all" | "today" | "tomorrow" | "overdue" | "week";
export type Intent = {
  intent: "list_pending" | "set_reminder" | "reminders" | "confirm" | "cancel" | "undo" | "hello" | "unknown";
  date: string | null; // YYYY-MM-DD, India time
  time: string | null; // HH:MM, 24-hour
  lang: Lang;
  range?: Range; // which follow-ups list_pending means; "all" when no day was said
  remove?: boolean; // reminders: the owner asked to remove one
  to?: { date: string | null; time: string | null }; // reminders: move them to this day and/or time; date and time above pick which
};
export type Customer = { id: string; name: string; name_te: string; phone: string; followUp: boolean; dueInDays?: number };
export type Reminder = {
  id: string;
  customerId: string;
  customerName: string;
  at: string;
  createdAt: string;
};
export type Session = {
  proposal?: { customers: Customer[]; at: string; move?: Reminder }; // `move`: the yes moves this saved reminder to `at`
  listed?: string[]; // ids in the last list: who "them" means
  last?: Record<string, number>; // wording used last time, per reply
  // The last save, removal or move, until undone or UNDO_MS passes. `back` holds the rows as they were
  // before a removal or move, which undo puts back; `moved` says it was a move.
  undo?: { ids: string[]; customers: Customer[]; at: number; back?: Reminder[]; moved?: true };
};
/** `display` goes on the screen; `speech` goes to the voice. */
export type Reply = { display: string; speech: string };

const TZ = "Asia/Kolkata";
const DAY_MS = 86_400_000;
// Only the last save, and only for a short while: a late "undo" never removes reminders the owner has kept.
const UNDO_MS = 5 * 60_000;

export function istDate(now: Date, addDays = 0): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(now.getTime() + addDays * DAY_MS));
}

// India has no daylight saving, so the +05:30 offset is exact all year.
export function istInstant(date: string, time: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const at = new Date(`${date}T${time}:00+05:30`);
  return Number.isNaN(at.getTime()) || istDate(at) !== date ? null : at; // rejects 30 Feb
}

// Which pending follow-ups a range covers, by days until due (below 0 is overdue).
// "This week" is the next 7 days from today.
export const IN_RANGE: Record<Range, (days: number) => boolean> = {
  all: () => true,
  today: (d) => d === 0,
  tomorrow: (d) => d === 1,
  overdue: (d) => d < 0,
  week: (d) => d >= 0 && d <= 6,
};
const SCOPE: Record<Lang, Record<Range, string>> = {
  en: { all: "pending", today: "due today", tomorrow: "due tomorrow", overdue: "overdue", week: "due this week" },
  te: { all: "pending", today: "ఈరోజు", tomorrow: "రేపు", overdue: "గడువు దాటిన", week: "ఈ వారం" },
};

// Values a template fills in. Each reply is rendered twice from the same wording: for the
// screen and for the voice. Only `when` differs; the voice reads the digits itself.
type Fill = {
  names: string; // customer names, in Telugu script for Telugu
  n: number;
  who: string; // "5 మంది"
  count: string; // "5"
  when: string; // "రేపు (29 నవం, ఆది) ఉదయం 10:00 కి" on screen, "రేపు ఉదయం 10 గంటలకు" spoken
  scope: string; // "due tomorrow" / "రేపు", for a filtered list
  from?: string; // a moved reminder's old day and time
};
type Wording = (f: Fill) => string;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// Telugu lines keep English words in Latin letters and Telugu in Telugu script: Sarvam
// reads romanised Telugu badly. Short sentences; every "done" starts with "Done".
const WORDINGS: Record<Lang, Record<string, Wording[]>> = {
  en: {
    pending: [
      (f) => `${cap(f.who)} ${f.n === 1 ? "customer has a pending follow-up" : "customers have pending follow-ups"}. ${f.names}.`,
      (f) => `You have ${f.who} ${f.n === 1 ? "customer" : "customers"} to follow up with. ${f.names}.`,
      (f) => `${f.names}. ${f.n === 1 ? "That's the one" : `That's ${f.who}`} waiting for a follow-up.`,
    ],
    nonePending: [() => "No pending follow-ups right now. You're all caught up.", () => "Nobody is waiting for a follow-up today."],
    pendingIn: [
      (f) => `${f.n === 1 ? "1 follow-up" : `${f.who} follow-ups`} ${f.scope}: ${f.names}.`,
      (f) => `${f.names}. ${f.n === 1 ? "That's the one" : `That's ${f.who}`} ${f.scope}.`,
    ],
    noneIn: [(f) => `No follow-ups ${f.scope}.`, (f) => `Nothing ${f.scope} right now.`],
    nobodyListed: [() => "That list was empty, so there's no one to remind. Ask me who has pending follow-ups."],
    askWhen: [() => "When should I remind you? You can say, tomorrow at ten.", () => "Sure. What day and time?"],
    past: [() => "That time has already gone. Tell me a later time.", () => "That's in the past. Please pick a later time."],
    readBack: [
      (f) => `Okay. A reminder for ${f.names}, ${f.when}. Shall I save it?`,
      (f) => `So, ${f.when}, I'll remind you about ${f.names}. Should I go ahead?`,
    ],
    done: [
      (f) => `Done. ${cap(f.count)} ${f.n === 1 ? "reminder" : "reminders"} saved. Say undo to take it back.`,
      (f) => `Done. I'll remind you ${f.when}. Say undo to take it back.`,
    ],
    savedNow: [
      (f) => `Done. A reminder for ${f.names}, ${f.when}. Say undo to take it back.`,
      (f) => `Saved. I'll remind you about ${f.names}, ${f.when}. Say undo to take it back.`,
    ],
    alreadySaved: [(f) => `${f.names} already ${f.n === 1 ? "has" : "have"} a reminder ${f.when}. Nothing new was saved.`],
    whoUnknown: [(f) => `I couldn't find ${f.names} in your customers, so nothing was saved. Please say the name again.`],
    askMove: [(f) => `${f.names} already has a reminder ${f.from}. Shall I move it to ${f.when}?`],
    moved: [
      (f) => `Moved ${f.n === 1 ? "the reminder" : `${f.count} reminders`} for ${f.names} from ${f.from} to ${f.when}. Say undo to put ${f.n === 1 ? "it" : "them"} back.`,
    ],
    moveWho: [() => "Nothing was changed. Tell me whose reminder to move, for example: move Ravi's reminder to 4 pm."],
    moveWhen: [() => "Nothing was changed. To what day or time should I move it? You can say, to tomorrow at four."],
    movedBack: [(f) => `Okay, the old time is back for ${f.names}.`],
    moveLater: [() => "I can't move a reminder yet, so nothing was changed."],
    undone: [
      (f) => `Okay, taken back. ${cap(f.count)} ${f.n === 1 ? "reminder" : "reminders"} removed.`,
      (f) => `Taken back. No reminder for ${f.names}.`,
    ],
    nothingToUndo: [() => "There's nothing to undo right now.", () => "Nothing to take back right now."],
    // Read from the saved list each time; `when` is the list itself.
    savedFound: [
      (f) => `I checked: ${f.n === 1 ? "1 saved reminder" : `${f.count} saved reminders`}. ${f.when}.`,
      (f) => `${f.n === 1 ? "1 reminder is" : `${f.count} reminders are`} saved. ${f.when}.`,
    ],
    savedNone: [
      (f) => `I checked: no saved reminder${f.names ? ` for ${f.names}` : ""}${f.scope ? ` ${f.scope}` : ""}.`,
      (f) => `There's no saved reminder${f.names ? ` for ${f.names}` : ""}${f.scope ? ` ${f.scope}` : ""}. I checked.`,
    ],
    removeLater: [() => "I can't remove one reminder by name yet, so nothing was removed."],
    removeWho: [() => "Nothing was removed. Tell me whose reminder to remove, for example: remove Ravi's reminder for tomorrow."],
    removed: [
      (f) => `Removed ${f.n === 1 ? "1 reminder" : `${f.count} reminders`}: ${f.when}. Say undo to bring ${f.n === 1 ? "it" : "them"} back.`,
      (f) => `Done, ${f.n === 1 ? "1 reminder" : `${f.count} reminders`} removed: ${f.when}. Say undo to bring ${f.n === 1 ? "it" : "them"} back.`,
    ],
    restored: [(f) => `Okay, brought back the reminders for ${f.names}.`, (f) => `Put back. The reminders for ${f.names} are saved again.`],
    savedUnread: [() => "I couldn't read the saved reminders just now, so I can't tell you. Please ask again."],
    cancelled: [() => "Okay, cancelled. Nothing saved.", () => "No problem. I didn't save anything."],
    ok: [() => "Okay.", () => "Alright."],
    nothing: [
      () => "There's nothing to confirm right now. Ask me who needs a follow-up.",
      () => "Nothing is waiting for a yes. Ask me about pending follow-ups first.",
    ],
    waiting: [() => "Should I save it? Just say yes or no.", () => "Say yes to save, or no to cancel."],
    hello: [() => "Yes, I can hear you. How can I help?", () => "I'm here and listening. Go ahead."],
    help: [
      () => "I can tell you who needs a follow-up, and set reminders. Try asking, who has pending follow-ups?",
      () => "Ask me which customers have pending follow-ups.",
    ],
  },
  te: {
    pending: [
      (f) => `${f.n === 1 ? "ఒక customer" : `${f.who} customers`} కి follow-up pending ఉంది. ${f.names}.`,
      (f) => `Follow-up కోసం ${f.who} ఉన్నారు. ${f.names}.`,
      (f) => (f.n === 1 ? `${f.names} కి follow-up చేయాలి.` : `${f.names}. వీళ్ళందరికీ follow-up చేయాలి.`),
    ],
    nonePending: [() => "ఇప్పుడు ఎవరికీ follow-up pending లేదు.", () => "అందరికీ follow-up అయిపోయింది. ఏమీ pending లేదు."],
    pendingIn: [
      (f) => `${f.scope} ${f.n === 1 ? "ఒక్కరికే" : `${f.who} కి`} follow-up ఉంది. ${f.names}.`,
      (f) => `${f.names}. ${f.scope} follow-up ${f.n === 1 ? "వీరికే" : "వీళ్ళకి"}.`,
    ],
    noneIn: [(f) => `${f.scope} ఎవరికీ follow-up లేదు.`, (f) => `${f.scope} follow-ups ఏమీ లేవు.`],
    nobodyListed: [() => "ఆ list లో ఎవరూ లేరు, అందుకే reminder పెట్టలేను. ముందు pending follow-ups ఎవరికి ఉన్నాయో అడగండి."],
    askWhen: [() => "ఎప్పుడు గుర్తు చేయాలి? రేపు పది గంటలకు, అలా చెప్పండి.", () => "సరే. ఏ రోజు, ఏ టైమ్ కి?"],
    past: [() => "ఆ టైమ్ అయిపోయింది. ఇంకొంచెం తర్వాతి టైమ్ చెప్పండి.", () => "అది ఇప్పటికే దాటిపోయింది. వేరే టైమ్ చెప్పండి."],
    readBack: [
      (f) => `సరే. ${f.names} కి, ${f.when} reminder పెడతాను. పెట్టనా?`,
      (f) => `${f.when}, ${f.names} గురించి గుర్తు చేస్తాను. Save చేయనా?`,
    ],
    done: [
      (f) => `Done. ${f.count} reminders save చేశాను. వెనక్కి కావాలంటే undo అనండి.`,
      (f) => `Done. ${f.when} గుర్తు చేస్తాను. వెనక్కి కావాలంటే undo అనండి.`,
    ],
    savedNow: [
      (f) => `Done. ${f.names} కి, ${f.when} reminder పెట్టాను. వెనక్కి కావాలంటే undo అనండి.`,
      (f) => `${f.when}, ${f.names} గురించి గుర్తు చేస్తాను. Save చేశాను. వెనక్కి కావాలంటే undo అనండి.`,
    ],
    alreadySaved: [(f) => `${f.names} కి ${f.when} reminder ఇప్పటికే ఉంది. కొత్తది ఏదీ save చేయలేదు.`],
    whoUnknown: [(f) => `${f.names} మీ customers లో కనిపించలేదు, అందుకే ఏదీ save చేయలేదు. పేరు మళ్ళీ చెప్పండి.`],
    askMove: [(f) => `${f.names} కి ఇప్పటికే ${f.from} reminder ఉంది. దాన్ని ${f.when} మార్చనా?`],
    moved: [
      (f) => `${f.names} ${f.n === 1 ? "reminder" : `${f.count} reminders`} మార్చాను: ${f.from} నుంచి, ఇప్పుడు ${f.when}. పాత time కావాలంటే undo అనండి.`,
    ],
    moveWho: [() => "ఏదీ మార్చలేదు. ఎవరి reminder మార్చాలో చెప్పండి. ఉదాహరణకి: రవి reminder ని 4 కి మార్చు."],
    moveWhen: [() => "ఏదీ మార్చలేదు. ఏ రోజు, ఏ time కి మార్చాలి? ఉదాహరణకి: రేపు 4 కి."],
    movedBack: [(f) => `సరే, ${f.names} reminder మళ్ళీ పాత time కి వచ్చింది.`],
    moveLater: [() => "ఇప్పుడు reminder మార్చలేను, అందుకే ఏదీ మార్చలేదు."],
    undone: [(f) => `సరే, వెనక్కి తీసుకున్నాను. ${f.count} reminders తీసేశాను.`, (f) => `వెనక్కి తీసుకున్నాను. ${f.names} కి reminder లేదు.`],
    nothingToUndo: [() => "ఇప్పుడు వెనక్కి తీసుకోవడానికి ఏమీ లేదు.", () => "Undo చేయడానికి ఏమీ లేదు."],
    savedFound: [
      (f) => `చూశాను. ${f.n === 1 ? "ఒక reminder save అయి ఉంది" : `${f.count} reminders save అయి ఉన్నాయి`}. ${f.when}.`,
      (f) => `${f.n === 1 ? "ఒక reminder ఉంది" : `${f.count} reminders ఉన్నాయి`}. ${f.when}.`,
    ],
    savedNone: [
      (f) => `చూశాను. ${f.names ? `${f.names} కి ` : ""}${f.scope ? `${f.scope} ` : ""}ఏ reminder save అయి లేదు.`,
      (f) => `${f.names ? `${f.names} కి ` : ""}${f.scope ? `${f.scope} ` : ""}reminder ఏమీ లేదు. చూశాను.`,
    ],
    removeLater: [() => "ఒక్క reminder ని పేరుతో తీసేయడం ఇంకా రాదు. ఏదీ తీసేయలేదు."],
    removeWho: [() => "ఏదీ తీసేయలేదు. ఎవరి reminder తీసేయాలో చెప్పండి. ఉదాహరణకి: రవి reminder రేపటిది తీసేయి."],
    removed: [
      (f) => `${f.n === 1 ? "ఒక reminder" : `${f.count} reminders`} తీసేశాను: ${f.when}. మళ్ళీ కావాలంటే undo అనండి.`,
      (f) => `Done. ${f.n === 1 ? "ఒక reminder" : `${f.count} reminders`} తీసేశాను: ${f.when}. మళ్ళీ కావాలంటే undo అనండి.`,
    ],
    restored: [(f) => `సరే, ${f.names} reminders మళ్ళీ పెట్టాను.`, (f) => `${f.names} reminders మళ్ళీ save చేశాను.`],
    savedUnread: [() => "Save చేసిన reminders ఇప్పుడు చదవలేకపోయాను. మళ్ళీ అడగండి."],
    cancelled: [() => "సరే, cancel చేశాను. ఏదీ save చేయలేదు.", () => "పర్లేదు. ఏమీ save చేయలేదు."],
    ok: [() => "సరే.", () => "ఓకే."],
    nothing: [
      () => "ఇప్పుడు confirm చేయడానికి ఏమీ లేదు. ముందు pending follow-ups అడగండి.",
      () => "Save చేయడానికి ఏమీ లేదు. ఎవరికి follow-up ఉందో అడగండి.",
    ],
    waiting: [() => "Save చేయనా? అవును లేదా వద్దు అని చెప్పండి.", () => "Save చేయాలంటే అవును అనండి. వద్దంటే వద్దు అనండి."],
    hello: [() => "హా, వింటున్నాను. చెప్పండి.", () => "ఉన్నాను, వింటున్నాను. ఏం కావాలి?"],
    help: [
      () => "ఎవరికి follow-up pending ఉందో చెప్తాను. Reminders కూడా పెడతాను. ఇలా అడగండి, pending follow-ups ఎవరికి ఉన్నాయి?",
      () => "Pending follow-ups ఎవరికి ఉన్నాయో అడగండి.",
    ],
  },
};

// What Trishar says about ERIX. Fixed lines, built by code: a read-back says exactly what ERIX
// will send, and the four cases the owner must be able to act on (permission off, connection
// gone, daily limit, WhatsApp's 24-hour window) never depend on a model's wording. The same holds
// for a sales call to a lead who has not agreed to calls: the owner's yes is not the lead's consent.
// `who` is a lead's name; `what` is a message, a call's goal, a note, a stage or a result;
// `kind` is the kind of call (sales, service, ...), as ERIX is told it.
type ErixFill = { who?: string; what?: string; kind?: string };

// The switch in ERIX that a tool needs, named as the ERIX card on the page names it.
const SWITCHES: [RegExp, en: string, te: string][] = [
  [/^erix_connect_whatsapp_/, "Send WhatsApp messages", "WhatsApp messages పంపడం"],
  [/^erix_connect_voice_/, "Place phone calls", "phone calls చేయడం"],
  [/^erix_crm_(notes_add|contacts_move_stage)$/, "Add notes, move stages", "notes రాయడం, stages మార్చడం"],
  [/^erix_crm_/, "Read leads and follow-ups", "leads, follow-ups చూడడం"],
];
/** "" when the tool is not one Trishar knows: the owner then hears the general line. */
export const switchFor = (tool: string, lang: Lang) => SWITCHES.find(([re]) => re.test(tool))?.[lang === "te" ? 2 : 1] ?? "";

const ERIX: Record<Lang, Record<string, (f: ErixFill) => string>> = {
  en: {
    notPermitted: (f) => `ERIX hasn't given me this permission, boss${f.what ? `: "${f.what}"` : ""}. Switch it on in ERIX settings.`,
    needsErix: () => "That needs ERIX, boss. Press Connect ERIX, then switch on what I may do there: leads, notes and stages, WhatsApp, calls.",
    sample: () => "These are sample customers. Connect ERIX to see your own leads.",
    reconnect: () => "The ERIX connection is gone. Please connect ERIX again.",
    limit: () => "Today's limit in ERIX is used up, boss. It starts again at midnight, or you can raise it in ERIX settings.",
    // Plain text only, no templates (the founder, 13 Dec 2026): the customer has to write first.
    window: () => "There is no 24-hour window open with this customer, so I can't send a WhatsApp now. Could you please ask them to send a message to the ERIX number? Then I will send it.",
    busy: () => "ERIX isn't answering right now. Please try again in a moment.",
    refused: () => "ERIX did not do this.",
    lost: () => "I didn't get that, boss. Please say it again.",
    connecting: () => "Opening ERIX so you can connect. Press Allow there.",
    connected: () => "ERIX is already connected.",
    whyCall: (f) => `Why should I call ${f.who}?`,
    whichCall: () => "Is this a sales call or a service call?",
    whatToSay: (f) => `What should I tell ${f.who} on WhatsApp?`,
    askWhatsapp: (f) => `Shall I send this message to ${f.who}? "${f.what}"`,
    askCall: (f) => (f.what ? `Shall I place a ${f.kind} call to ${f.who} about this? "${f.what}"` : `Shall I place a ${f.kind} call to ${f.who}?`),
    askNote: (f) => `Shall I add this note for ${f.who}? "${f.what}"`,
    askStage: (f) => `Shall I move ${f.who} to the "${f.what}" stage?`,
    askAgain: () => "Please say yes or no.",
    sentWhatsapp: (f) => `Done. The message went to ${f.who}.`,
    sentCall: (f) => `Calling ${f.who} now. I'll tell you how it went.`,
    sentNote: (f) => `Done. The note is saved for ${f.who}.`,
    sentStage: (f) => `Done. ${f.who} is now in "${f.what}".`,
    cancelled: () => "Okay, cancelled. Nothing was done.",
    timeout: () => "I didn't hear a yes, so I cancelled. Nothing was done.",
    late: () => "That took too long, so I cancelled it. Please ask me again.",
    hoursClosed: (f) => `Calling hours are closed right now, so I did not call ${f.who}.`,
    noSalesConsent: (f) => `${f.who || "This contact"} has not agreed to calls, so I can't place a sales call.`,
    callDone: (f) => `Call to ${f.who}: ${f.what}.`,
    callOver: (f) => `Call to ${f.who}: ${f.what}. Shall I add a note?`,
    noteAsk: () => "Shall I add a note?",
    laptopOnly: () => "ERIX is only for the owner: on the computer that runs Trishar, or signed in with the passcode.",
    callGoing: () => `The call is still going. Ask me "call status" in a while.`,
  },
  te: {
    notPermitted: (f) => `ERIX లో ఈ permission ఇవ్వలేదు, boss${f.what ? `: "${f.what}"` : ""}. ERIX settings లో on చేయండి.`,
    needsErix: () => "దీనికి ERIX కావాలి, boss. Connect ERIX నొక్కండి. అక్కడ నేను ఏమి చేయొచ్చో on చేయండి: leads, notes, stages, WhatsApp, calls.",
    sample: () => "ఇవి sample customers. మీ సొంత leads కోసం ERIX connect చేయండి.",
    reconnect: () => "ERIX connection పోయింది. మళ్ళీ connect చేయండి.",
    limit: () => "ERIX లో ఈరోజు limit అయిపోయింది, boss. రాత్రి 12 తర్వాత మళ్ళీ మొదలవుతుంది, లేదా ERIX settings లో limit పెంచండి.",
    window: () => "ఈ customer తో 24-hour window open లో లేదు, అందుకే ఇప్పుడు WhatsApp పంపలేను. వారిని ERIX number కి ఒక message పంపమని చెప్పండి. అప్పుడు నేను పంపుతాను.",
    busy: () => "ERIX ఇప్పుడు answer ఇవ్వడం లేదు. కొంచెం ఆగి మళ్ళీ try చేయండి.",
    refused: () => "ERIX ఇది చేయలేదు.",
    lost: () => "అర్థం కాలేదు, boss. మళ్ళీ చెప్పండి.",
    connecting: () => "ERIX connect చేయడానికి page open చేస్తున్నాను. అక్కడ Allow నొక్కండి.",
    connected: () => "ERIX ఇప్పటికే connect అయి ఉంది.",
    whyCall: (f) => `${f.who} కి ఎందుకు కాల్ చేయాలి?`,
    whichCall: () => "ఇది sales call ఆ, service call ఆ?",
    whatToSay: (f) => `${f.who} కి WhatsApp లో ఏమి చెప్పాలి?`,
    askWhatsapp: (f) => `${f.who} కి ఈ message పంపనా? "${f.what}"`,
    askCall: (f) => (f.what ? `${f.who} కి ${f.kind} call చేసి ఇది చెప్పమంటారా? "${f.what}"` : `${f.who} కి ${f.kind} call చేయమంటారా?`),
    askNote: (f) => `${f.who} కి ఈ note add చేయనా? "${f.what}"`,
    askStage: (f) => `${f.who} ని "${f.what}" stage కి మార్చనా?`,
    askAgain: () => "అవును లేదా వద్దు అని చెప్పండి.",
    sentWhatsapp: (f) => `Done. ${f.who} కి message పంపాను.`,
    sentCall: (f) => `${f.who} కి call చేస్తున్నాను. అయిపోగానే చెప్తాను.`,
    sentNote: (f) => `Done. ${f.who} కి note add చేశాను.`,
    sentStage: (f) => `Done. ${f.who} ఇప్పుడు "${f.what}" stage లో ఉన్నారు.`,
    cancelled: () => "సరే, cancel చేశాను. ఏమీ చేయలేదు.",
    timeout: () => "అవును అని వినపడలేదు, అందుకే cancel చేశాను. ఏమీ చేయలేదు.",
    late: () => "చాలా ఆలస్యమైంది, అందుకే cancel చేశాను. మళ్ళీ అడగండి.",
    hoursClosed: (f) => `ఇప్పుడు calling hours close అయ్యాయి, అందుకే ${f.who} కి call చేయలేదు.`,
    noSalesConsent: (f) => `${f.who || "ఈ contact"} consent లేదు, sales call చేయలేను.`,
    callDone: (f) => `${f.who} call: ${f.what}.`,
    callOver: (f) => `${f.who} call: ${f.what}. Note add చేయనా?`,
    noteAsk: () => "Note add చేయనా?",
    laptopOnly: () => "ERIX owner కి మాత్రమే: Trishar run అవుతున్న computer లో మాత్రమే, లేదా passcode తో sign in అయ్యాక.",
    callGoing: () => `Call ఇంకా జరుగుతోంది. కాసేపటి తర్వాత "call status" అని అడగండి.`,
  },
};
export type ErixLine = keyof (typeof ERIX)["en"];

/** One fixed ERIX line. `shown` adds text for the screen only (ERIX's own sentence). */
export function erixSay(lang: Lang, key: string, fill: ErixFill = {}, shown = ""): Reply {
  const speech = ERIX[lang][key](fill);
  return { display: shown ? `${speech} (${shown})` : speech, speech };
}

// How a call ended, by ERIX's own code (its endReason, outcome, disposition or status): one fixed
// short line each, English and Telugu. No model words a call's result.
const CALL_ENDS: Record<string, [en: string, te: string]> = {
  // They talked.
  interested: ["they are interested", "customer interest చూపించారు"],
  not_interested: ["they are not interested", "customer కి interest లేదు"],
  goal_met: ["the call went well", "call బాగా జరిగింది"],
  not_met: ["they talked, but it was not settled", "మాట్లాడారు, కానీ పని కాలేదు"],
  call_me_later: ["they asked for a call later", "తర్వాత call చేయమన్నారు"],
  callback: ["they asked for a call later", "తర్వాత call చేయమన్నారు"],
  handed_off: ["the call was passed to your team", "call మీ team కి వెళ్ళింది"],
  transferred: ["the call was passed to your team", "call మీ team కి వెళ్ళింది"],
  opted_out: ["they asked not to be called again", "ఇక call చేయవద్దన్నారు"],
  wrong_number: ["it was a wrong number", "అది wrong number"],
  hangup_without_report: ["the call ended, but no result came", "call అయింది, కానీ result రాలేదు"],
  // Nobody talked.
  answered_silent: ["they picked up, but nothing was heard", "phone ఎత్తారు, కానీ ఏమీ వినపడలేదు"], // Trishar's own code, see callResult
  no_answer: ["they did not pick up", "phone ఎత్తలేదు"],
  timeout: ["they did not pick up", "phone ఎత్తలేదు"],
  busy: ["the line was busy", "line busy గా ఉంది"],
  rejected: ["they cut the call", "call cut చేశారు"],
  cancel: ["the call was cut before it connected", "కలవకముందే call cut అయింది"],
  voicemail: ["it went to voicemail", "voicemail కి వెళ్ళింది"],
  // The call was never placed.
  provider_error: ["the phone company could not place the call", "phone company call కలపలేదు"],
  not_placed: ["the call could not start, please try again", "call start కాలేదు, మళ్ళీ try చేయండి"],
  runtime_unavailable: ["the calling service was not reachable", "calling service అందలేదు"],
  lines_busy: ["all your phone lines were busy", "మీ phone lines అన్నీ busy గా ఉన్నాయి"],
  lines_full: ["all your phone lines were busy", "మీ phone lines అన్నీ busy గా ఉన్నాయి"],
  number_gone: ["your calling number is no longer in ERIX", "మీ calling number ERIX లో లేదు"],
  no_agent: ["no voice agent is set in ERIX", "ERIX లో voice agent set చేయలేదు"],
  no_credits: ["there was not enough balance", "balance సరిపోలేదు"],
  low_balance: ["there was not enough balance", "balance సరిపోలేదు"],
  minutes_used_up: ["this month's call minutes are used up", "ఈ నెల call minutes అయిపోయాయి"],
  kill_switch: ["phone calls are switched off in ERIX", "ERIX లో phone calls off లో ఉన్నాయి"],
  gate_closed: ["phone calls are switched off in ERIX", "ERIX లో phone calls off లో ఉన్నాయి"],
  not_set_up: ["phone calls are not set up in ERIX", "ERIX లో phone calls set చేయలేదు"],
  hours: ["calling hours were closed", "calling hours close అయ్యాయి"],
  dnd: ["this number is on Do Not Disturb", "ఈ number Do Not Disturb లో ఉంది"],
  do_not_call: ["they asked not to be called again", "ఇక call చేయవద్దన్నారు"],
  // ERIX's own words for a local run with test keys, so the owner hears the same phrase ERIX shows.
  sandbox: ["sandbox: not sent, no real call was placed", "sandbox: not sent, నిజమైన call వెళ్ళలేదు"],
  // What ERIX says when it has nothing more exact.
  completed: ["the call is complete", "call పూర్తయింది"],
  hangup: ["the call is complete", "call పూర్తయింది"],
  failed: ["the call did not go through", "call కాలేదు"],
  error: ["the call did not go through", "call కాలేదు"],
  not_called: ["the call did not go through", "call కాలేదు"],
};
const VAGUE = new Set(["completed", "hangup", "failed", "error", "not_called"]);
/** No word came from the lead: a summary of such a call can only be made up, so none is shown or saved. */
export const NOBODY_TALKED = new Set(["answered_silent", "no_answer", "timeout", "busy", "rejected", "cancel", "voicemail"]);

/**
 * Which line tells how a call ended, from ERIX's codes in order of how exact they are. An exact
 * code wins over a vague one. With no exact code, the first code Trishar has no line for comes
 * back as `unknown`: it is shown on screen as ERIX sent it, and the spoken line stays fixed
 * ("the call did not go through", unless ERIX also said the call was completed).
 */
export function callEnd(codes: unknown[]): { code: string; unknown: string } {
  // Only something shaped like a code counts ("no-answer", "provider_error"): a sentence from outside is dropped here,
  // so it can never reach the screen.
  const all = codes
    .filter((c): c is string => typeof c === "string")
    .map((c) => c.trim().toLowerCase())
    .filter((c) => /^[a-z0-9_-]{1,40}$/.test(c))
    .map((c) => c.replaceAll("-", "_"));
  const known = all.filter((c) => c in CALL_ENDS);
  const exact = known.find((c) => !VAGUE.has(c));
  if (exact) return { code: exact, unknown: "" };
  return { code: known[0] ?? "failed", unknown: all.find((c) => !(c in CALL_ENDS)) ?? "" };
}
export const callEndSaid = (lang: Lang, code: string): string => (CALL_ENDS[code] ?? CALL_ENDS.failed)[lang === "te" ? 1 : 0];

// Words heard where a name goes ("for them", "repu ki") that are not names.
const NOT_NAMES = new Set(
  ("them all everyone everybody those these the this that my our me us him her his it today tomorrow tonight morning evening " +
    "afternoon night noon lunch pending follow followups customers customer people leads lead reminder reminders " +
    "andari andariki andaru vaalla valla vaallaki vallaki repu eeroju ellundi ganta gantala gantalaki udayam sayantram madhyahnam ratri " +
    "వాళ్ళ వాళ్ళకి అందరి అందరికీ రేపు ఈరోజు గంటల").split(" "),
);
/** Words heard where a name goes: "for Dhanesh", "call Dhanesh", "Dhanesh ki". */
export const nameSaid = (said: string): string[] =>
  [...said.normalize("NFC").matchAll(/\b(?:for|call|about)\s+([a-z]{3,})|([\p{L}\p{M}]{3,})\s+(?:ki|ku|కి|కు)(?![\p{L}\p{M}])/giu)]
    .map((m) => m[1] ?? m[2])
    .filter((w) => !NOT_NAMES.has(w.toLowerCase()));

// `remove` takes back saved reminders by id; without it nothing can be undone. `atOnce` is Guard's
// decision for a reminder: save it at once, or read it back and wait for a yes (the default).
// `saved` is the saved reminders as just read (undefined when they could not be read), and `said`
// the owner's words, to find whom a question about them names. `drop` removes saved reminders by
// id and returns the rows removed (given only when Guard's table lets a removal run at once);
// `restore` puts rows back as they were (removed ones saved again, moved ones at their old time), for
// undo. `move` saves the same rows at a new time and returns them as they were before (given only when
// Guard's table lets a move run).
type Options = {
  rng?: () => number;
  remove?: (ids: string[]) => void;
  atOnce?: boolean;
  saved?: Reminder[];
  said?: string;
  drop?: (ids: string[]) => Reminder[];
  restore?: (rows: Reminder[]) => void;
  move?: (rows: Reminder[]) => Reminder[];
};

// `save` and `remove` must throw on failure: then the proposal or the undo stays and no "Done" is said.
export function respond(
  it: Intent,
  s: Session,
  now: Date,
  customers: Customer[],
  save: (reminders: Reminder[]) => void,
  { rng = Math.random, remove, atOnce = false, saved, said = "", drop, restore, move }: Options = {},
): Reply {
  const lang = it.lang;
  // Never the same wording twice in a row for the same reply.
  const pick = (key: string): Wording => {
    const options = WORDINGS[lang][key];
    const last = s.last?.[key];
    let i = Math.floor(rng() * options.length);
    if (options.length > 1 && i === last) i = (i + 1) % options.length;
    s.last = { ...s.last, [key]: i };
    return options[i];
  };
  const join = (names: string[]) => (lang === "te" ? names.join(", ") : new Intl.ListFormat("en-IN", { type: "conjunction" }).format(names));
  const say = (key: string, chosen: Customer[] = [], at?: Date, range: Range = "all"): Reply => {
    const w = pick(key);
    const n = chosen.length;
    const fill = { names: join(chosen.map((c) => (lang === "te" ? c.name_te : c.name))), n, who: lang === "te" ? `${n} మంది` : String(n), count: String(n), scope: SCOPE[lang][range] };
    return {
      display: w({ ...fill, when: at ? shownWhen(at, now, lang) + (lang === "te" ? " కి" : "") : "" }),
      speech: w({ ...fill, when: at ? spokenWhen(at, now, lang) : "" }),
    };
  };
  // A move says the old and the new day and time; several reminders can share one.
  const sayMove = (key: string, chosen: Customer[], from: Date[], to: Date[]): Reply => {
    const w = pick(key);
    const whens = (ds: Date[], f: typeof shownWhen) => [...new Set(ds.map((d) => f(d, now, lang)))].join(lang === "te" ? ", " : " and ");
    const n = from.length;
    const fill = { names: join(chosen.map((c) => (lang === "te" ? c.name_te : c.name))), n, who: String(n), count: String(n), scope: "" };
    return {
      display: w({ ...fill, from: whens(from, shownWhen), when: whens(to, shownWhen) + (lang === "te" ? " కి" : "") }),
      speech: w({ ...fill, from: whens(from, spokenWhen), when: whens(to, spokenWhen) }),
    };
  };
  const due = customers.filter((c) => c.followUp);
  // One save for both paths; it is what "undo" takes back.
  const saveNow = (chosen: Customer[], at: string, key: string): Reply => {
    const createdAt = now.toISOString();
    const rows = chosen.map((c) => ({ id: randomUUID(), customerId: c.id, customerName: c.name, at, createdAt }));
    save(rows);
    delete s.proposal;
    s.undo = { ids: rows.map((r) => r.id), customers: chosen, at: now.getTime() };
    return say(key, chosen, new Date(at));
  };
  // Customers the owner named: a whole word of the name (3+ letters), or the Telugu name.
  const words = new Set(said.toLowerCase().normalize("NFC").split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean));
  const heard = (name: string) => name.toLowerCase().split(/\s+/).some((w) => w.length >= 3 && words.has(w));
  const meant = customers.filter((c) => heard(c.name) || (c.name_te !== c.name && c.name_te.length > 1 && said.normalize("NFC").includes(c.name_te)));
  // Whom saved reminders are for, as customers (a lead from ERIX keeps its saved name).
  const peopleOf = (rows: Reminder[]): Customer[] =>
    [...new Map(rows.map((r) => [r.customerId, r])).values()].map((r) => {
      const c = customers.find((x) => x.id === r.customerId);
      return { id: r.customerId, name: r.customerName, name_te: c?.name_te ?? r.customerName, phone: "", followUp: false };
    });
  const clockOf = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

  switch (it.intent) {
    case "list_pending": {
      delete s.proposal;
      const range = it.range ?? "all";
      const shown = due.filter((c) => IN_RANGE[range](c.dueInDays ?? 0));
      s.listed = shown.map((c) => c.id);
      if (range === "all") return shown.length ? say("pending", shown) : say("nonePending");
      return shown.length ? say("pendingIn", shown, undefined, range) : say("noneIn", [], undefined, range);
    }

    case "set_reminder": {
      delete s.proposal;
      // A name picks only that person. A name that matches no customer saves nothing, never everyone.
      const unknown = meant.length ? undefined : nameSaid(said)[0];
      if (unknown) return say("whoUnknown", [{ id: "", name: unknown, name_te: unknown, phone: "", followUp: false }]);
      // Otherwise "them" is whoever the last list named; before any list, everyone due.
      const targets = meant.length ? meant : s.listed ? due.filter((c) => s.listed!.includes(c.id)) : due;
      if (!targets.length) return say(s.listed ? "nobodyListed" : "nonePending");
      const at = it.date && it.time ? istInstant(it.date, it.time) : null;
      if (!at) return say("askWhen");
      if (at <= now) return say("past");
      // The same person at the same time is never saved twice.
      const iso = at.toISOString();
      const fresh = targets.filter((c) => !saved?.some((r) => r.customerId === c.id && r.at === iso));
      if (!fresh.length) return say("alreadySaved", targets, at);
      // One named person with one upcoming reminder at another time: ask to move it, never add a second one silently.
      const upcoming = meant.length === 1 ? (saved ?? []).filter((r) => r.customerId === meant[0].id && new Date(r.at) > now) : [];
      if (upcoming.length === 1 && move) {
        s.proposal = { customers: meant, at: iso, move: upcoming[0] };
        return sayMove("askMove", meant, [new Date(upcoming[0].at)], [at]);
      }
      // The reply names who and when, because nothing was read back before the save.
      if (atOnce) return saveNow(fresh, iso, "savedNow");
      s.proposal = { customers: fresh, at: iso };
      return say("readBack", fresh, at);
    }

    case "confirm": {
      if (!s.proposal) return say("nothing");
      const { customers: chosen, at, move: was } = s.proposal;
      if (new Date(at) <= now) {
        delete s.proposal;
        return say("past");
      }
      if (was && move) {
        const before = move([{ ...was, at }]);
        delete s.proposal;
        // Gone from the list meanwhile, the move saved it again: then undo removes it.
        s.undo = before.length ? { ids: [], customers: [], at: now.getTime(), back: before, moved: true } : { ids: [was.id], customers: chosen, at: now.getTime() };
        return sayMove("moved", chosen, [new Date(was.at)], [new Date(at)]);
      }
      return saveNow(chosen, at, "done");
    }

    case "undo": {
      const last = s.undo;
      if (!last || now.getTime() - last.at > UNDO_MS || !(last.back ? restore : remove)) {
        delete s.undo;
        return say("nothingToUndo");
      }
      if (last.back) {
        // Undo of a removal or a move: the rows are put back as they were.
        restore!(last.back);
        delete s.undo;
        return say(last.moved ? "movedBack" : "restored", peopleOf(last.back));
      }
      remove!(last.ids);
      delete s.undo;
      return say("undone", last.customers);
    }

    case "reminders": {
      // Every fact here is read from the saved list just now; nothing unread is ever said.
      if (!saved) return say("savedUnread");
      const named = saved.filter((r) => heard(r.customerName) || meant.some((c) => c.id === r.customerId));
      const anyone = meant.length > 0 || named.length > 0;
      const rows = (anyone ? named : saved)
        .filter((r) => !it.date || istDate(new Date(r.at)) === it.date)
        .filter((r) => !it.time || clockOf(new Date(r.at)) === it.time)
        .sort((a, b) => a.at.localeCompare(b.at));
      const nameOf = (r: Reminder) => (lang === "te" ? (customers.find((c) => c.id === r.customerId)?.name_te ?? r.customerName) : r.customerName);
      const day = !it.date ? "" : it.date === istDate(now) ? (lang === "te" ? "ఈరోజు" : "today") : it.date === istDate(now, 1) ? (lang === "te" ? "రేపు" : "tomorrow") : lang === "te" ? "ఆ రోజు" : "on that day";
      const who = join([...new Set([...meant.map((c) => (lang === "te" ? c.name_te : c.name)), ...named.map(nameOf)])]);
      const fill = { names: who, n: rows.length, who: String(rows.length), count: String(rows.length), scope: day };
      let reply: Reply;
      if (!rows.length) {
        const w = pick("savedNone");
        reply = { display: w({ ...fill, when: "" }), speech: w({ ...fill, when: "" }) };
      } else {
        // One line per time: "Ravi Kumar and Asha Rao, tomorrow (Mon, 14 Dec), 10:00 am, twice".
        const byAt = new Map<string, Reminder[]>();
        for (const r of rows) byAt.set(r.at, [...(byAt.get(r.at) ?? []), r]);
        const lines = (when: typeof shownWhen) =>
          [...byAt].map(([at, group]) => {
            const names = [...new Set(group.map(nameOf))];
            const extra = group.length > names.length ? (lang === "te" ? `, ${group.length} సార్లు` : `, ${group.length === 2 ? "twice" : `${group.length} times`}`) : "";
            return `${join(names)}, ${when(new Date(at), now, lang)}${extra}`;
          }).join("; ");
        // A removal names someone, so "remove the reminders" alone never empties the whole list.
        if (it.remove && drop && anyone) {
          const gone = drop(rows.map((r) => r.id));
          s.undo = { ids: [], customers: [], at: now.getTime(), back: gone };
          const w = pick("removed");
          return { display: w({ ...fill, when: lines(shownWhen) }), speech: w({ ...fill, when: lines(spokenWhen) }) };
        }
        const w = pick("savedFound");
        reply = { display: w({ ...fill, when: lines(shownWhen) }), speech: w({ ...fill, when: lines(spokenWhen) }) };
      }
      if (it.to) {
        // A move names someone, and changes only that person's reminders.
        if (!anyone) return say("moveWho");
        if (!rows.length) return reply; // the checked "none"
        const to = it.to;
        if (!to.date && !to.time) return say("moveWhen");
        if (!move) return say("moveLater");
        const next = rows.map((r) => ({ r, at: istInstant(to.date ?? istDate(new Date(r.at)), to.time ?? clockOf(new Date(r.at))) }));
        if (next.some(({ at }) => !at || at <= now)) return say("past");
        const moved = next.map(({ r, at }) => ({ ...r, at: at!.toISOString() }));
        if (moved.every((m, i) => m.at === rows[i].at)) return say("alreadySaved", peopleOf(rows), new Date(rows[0].at));
        const before = move(moved);
        s.undo = { ids: [], customers: [], at: now.getTime(), back: before, moved: true };
        return sayMove("moved", peopleOf(rows), rows.map((r) => new Date(r.at)), moved.map((m) => new Date(m.at)));
      }
      if (!it.remove) return reply;
      // Named and nothing matched: the checked "none" already says nothing is there to remove.
      if (drop && anyone) return reply;
      const later = say(drop ? "removeWho" : "removeLater");
      return { display: `${reply.display} ${later.display}`, speech: `${reply.speech} ${later.speech}` };
    }

    case "cancel":
      if (!s.proposal) return say("ok");
      delete s.proposal;
      return say("cancelled");

    case "hello": {
      // "Can you hear me?" gets an answer at once; a reminder waiting for its yes is asked about again.
      if (!s.proposal) return say("hello");
      const [hi, wait] = [say("hello"), say("waiting")];
      return { display: `${hi.display} ${wait.display}`, speech: `${hi.speech} ${wait.speech}` };
    }

    default:
      return say(s.proposal ? "waiting" : "help");
  }
}
