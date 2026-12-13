// Intent: one utterance in, one intent out. Clear short phrases are read by keyword rules at
// once; anything else goes to Claude (src/ai/claude.ts). Without a key, or when Claude is slow or
// fails, the rules answer and the page says so.
import { claudeOn, readIntent } from "../ai/claude.ts";
import { istDate, type Intent, type Lang, type Range } from "./flow.ts";

export type Understood = { intent: Intent; via: "rules" | "claude"; notice?: string; tokens?: { input: number; output: number } };

export async function understand(text: string, now: Date, awaitingConfirm: boolean, useClaude = true): Promise<Understood> {
  const quick = fast(text, now);
  if (quick || !claudeOn || !useClaude) return { intent: quick ?? rules(text, now), via: "rules" };
  return askClaude(text, now, awaitingConfirm);
}

/** Claude alone (the eval compares it with the rules); falls back to the rules on failure. */
export async function askClaude(text: string, now: Date, awaitingConfirm: boolean): Promise<Understood> {
  if (!claudeOn) return { intent: rules(text, now), via: "rules", notice: "Claude is off." };
  const read = await readIntent(text, now, awaitingConfirm);
  if (!read) return { intent: rules(text, now), via: "rules" };
  const move = moving(norm(text), now);
  const intent: Intent =
    read.intent.intent !== "reminders" ? read.intent : move ? { ...read.intent, ...move, remove: false } : { ...read.intent, remove: REMOVE_WORD.test(norm(text)) };
  return { intent, via: "claude", tokens: read.tokens };
}

/**
 * "ERIX connect cheyyi", "connect ERIX": the owner wants to sign in. `names` are the app's name
 * and the ways speech-to-text writes it, as whole words ("Eric's connect cheyyi", never "generic").
 */
export const wantsConnect = (text: string, names: readonly string[]) =>
  names.some((n) => new RegExp(`(?<![a-z])${n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z])`).test(norm(text))) &&
  /connect|కనెక్ట్/i.test(text) &&
  !/disconnect|డిస్కనెక్ట్/i.test(text);

/** A word that says no or not: "vaddu", "kaadu", "don't", "pampaku" (don't send), "cheyyoddu" (don't do it). */
export const negative = (text: string) => NEG.test(norm(text)) || /pampaku|pampoddu|cheyyaku|cheyyoddu|పంపకు|పంపొద్దు|చేయకు|చేయొద్దు/.test(norm(text));

// A yes to a read-back counts at once only when the whole phrase is yes words: "avunu", "sare pampu",
// "ok send it", "go ahead", "make it okay like that". "Asha ki pampu" and "repu pampu" hold a send
// word and mean something else.
const YES = new Set("yes yeah yep ok okay sure haan ha avunu avnu sare save confirm pettu send pampu pampandi pampinchu cheyyi cheyyandi go do done proceed fine alright correct parledu alaage alage అవును అవునండి సరే ఓకే హా యెస్ సేవ్ పెట్టు పంపు పంపండి పంపించు చేయి చెయ్యి చేయండి పర్లేదు అలాగే".split(" "));
const YES_FILLER = new Set(["it", "please", "boss", "andi"]);
// Words that only carry a yes along: "make it okay like that", "go ahead and do it right away", "yes, make a call".
const ALONG = new Set(["ahead", "make", "like", "that", "this", "just", "then", "now", "and", "the", "a", "an", "same", "way", "right", "away", "place"]);
// The action's own word is a yes only for the action that waits: "ok call" for a call, never for a WhatsApp.
const ACTION_YES: Record<string, string[]> = {
  call: ["call", "kaal", "కాల్"],
  whatsapp: ["whatsapp", "message", "msg", "వాట్సాప్", "మెసేజ్"],
  note: ["note", "add", "నోట్"],
  stage: ["move", "stage", "change"],
};
// "Sure, no problem" is a yes: its "no" is not a no.
const NO_PROBLEM = /\b(no problems?|no issues?|not a problem|no worries|why not)\b/g;
export const okPhrase = (text: string) => norm(text).replace(NO_PROBLEM, "ok");
/** "Got it", "noted", "understood": the owner heard something, which is not a yes to anything. */
export const acknowledged = (text: string) => /\b(got it|noted|understood|i see|thanks|thank you)\b/.test(norm(text));
/** The phrase names an action other than the one read back: "okay, call" while a WhatsApp waits. */
export const otherAction = (text: string, kind: string) => {
  const words = okPhrase(text).split(/\s+/);
  return Object.entries(ACTION_YES).some(([k, ws]) => k !== kind && ws.some((w) => words.includes(w)));
};
/** `kind` is the action read back (call, whatsapp, note, stage), so its own word counts as a yes. */
export const plainYes = (text: string, kind = "") => {
  const words = okPhrase(text).split(/\s+/).filter(Boolean);
  const also = new Set(ACTION_YES[kind] ?? []);
  const yes = (w: string) => YES.has(w) || also.has(w);
  return words.length > 0 && words.length <= 7 && words.some(yes) && words.every((w) => yes(w) || YES_FILLER.has(w) || ALONG.has(w));
};
// The same for a no to a question of Trishar's: "vaddu", "no boss", "cancel cheyyi". The owner's
// reason may hold a no-word and still be the reason ("payment ledu ani gurthu cheyyi").
const NO = new Set("no nope vaddu oddu kaadu kadu ledu cancel stop wait don't dont వద్దు కాదు లేదు ఆపు నో క్యాన్సిల్".split(" "));
const NO_FILLER = new Set([...YES_FILLER, "cheyyi", "cheyyandi", "చేయి", "చేయండి"]);
export const plainNo = (text: string) => {
  const words = norm(text).split(/\s+/).filter(Boolean);
  return words.length > 0 && words.length <= 4 && words.some((w) => NO.has(w)) && words.every((w) => NO.has(w) || NO_FILLER.has(w));
};

const norm = (text: string) => text.toLowerCase().normalize("NFC").replace(/[?!.,।]/g, " ").trim();
// Speech-to-text writes English loanwords in Telugu script: రిమైండర్, సేవ్, మార్నింగ్.
const REMIND = /remind|రిమైండ|gurthu|గుర్తు/; // రిమైండ, no virama: matches రిమైండర్ and రిమైండ్
const NEG = /\b(no|not|don'?t|dont|never|cancel|stop|wait|vaddu|kaadu|kadu|ledu)\b|వద్దు|కాదు|ఆపు/;
// Words that carry no language: after "ok" the reply stays in the language already in use.
const NEUTRAL = /^(ok|okay|yes|yeah|yep|no|nope|sure|save|cancel|done|undo|haan|ha|hmm)( (ok|okay|yes|please|it|save))*$/;
// Taking back the last save counts only as a whole phrase, so "undo" inside a request removes
// nothing. A phrase is undo when it holds an undo word (or "take … back") and every other word is
// a filler: "please undo it", "make it undo", "undo karo please", "venakki teesuko". A name, a day or
// a "don't" is not a filler, so "undo the reminder for Ravi" stays a request. Claude reads other languages.
// "Andu", "undu": how speech-to-text wrote a spoken "undo" (13 Dec 2026, "Trishar Andu. Andu.").
const UNDO_WORDS = new Set("undo andu undu undoo andoo అండు అన్డు అన్డూ venakki వెనక్కి wapas vapas वापस".split(" "));
const UNDO_FILLER = new Set(
  "ok okay yeah yes hey oh sorry actually trishar trisha please pls plz it that this make do just the last one now can you could take back reminder reminders save saved boss sir andi ji cheyyi cheyyandi cheyyu karo kar kardo pannu pannunga lo le teesuko teesko tiskondi teesukondi తీసుకో తీసుకోండి చేయి చేయండి लो ले करो कर दो".split(" "),
);
const undoPhrase = (s: string) => {
  const words = s.split(/\s+/).filter(Boolean);
  const said = words.some((w) => UNDO_WORDS.has(w)) || (words.includes("take") && words.includes("back"));
  return said && words.length <= 7 && words.every((w) => UNDO_WORDS.has(w) || UNDO_FILLER.has(w));
};

export const neutral = (text: string) => NEUTRAL.test(norm(text));

// A question about reminders already saved: show, check, how many, or remove one. A "set" word wins,
// so "set a reminder for Ravi, what time is free" is still a new reminder.
const ASK_SAVED =
  /\b(show|list|see|check|which|what|any|how many|saved|is there|are there|do i have|do we have|chupinchu|choopinchu|chupinchandi|enni|unnaya|unnayi|undaa?|undi|dikhao|kitne|remove|delete|teeseyyi|teesey|teesei|teeseyandi|hatao|hata do)\b|చూపించు|చూపించండి|ఉన్నాయా|ఉందా|ఎన్ని|తీసేయ్|తీసేయి|తీసేయండి|दिखाओ|हटाओ|कितने/;
const REMOVE_WORD = /\b(remove|delete|teeseyyi|teesey|teesei|teeseyandi|hatao|hata do)\b|తీసేయ్|తీసేయి|తీసేయండి|हटाओ/;
const SET_WORD = /\b(set|pettu|pettandi|petti|pettali|add|create|remind me)\b|పెట్టు|పెట్టండి/;
// Moving a saved reminder: "move Ravi's reminder to 4 pm", "reschedule Ravi to tomorrow 11 am", "Ravi reminder ni 4 ki maarchu".
const MOVE_WORD = /\b(reschedul\w*|move|shift|change|postpone|prepone|update|maarchu|marchu|maarchandi|marchandi)\b|మార్చు|మార్చండి/;

const dayIn = (s: string) =>
  /day after|ellundi|ఎల్లుండి/.test(s) ? 2 : /tomorrow|repu|repati|రేపు|రేపటి/.test(s) ? 1 : /today|eeroju|ivala|ఈ ?రోజు|ఇవాళ/.test(s) ? 0 : null;

/** A move of saved reminders: which ones (the day and time before the last "to") and where to (after it;
 * the whole sentence when there is no "to", as in Telugu). Null when nothing is being moved. */
function moving(s: string, now: Date): Pick<Intent, "date" | "time" | "to"> | null {
  if (!MOVE_WORD.test(s) || REMOVE_WORD.test(s)) return null;
  const cut = s.lastIndexOf(" to ");
  const [before, after] = cut < 0 ? ["", s] : [s.slice(0, cut), s.slice(cut + 4)];
  const day = (x: string) => {
    const d = dayIn(x);
    return d === null ? null : istDate(now, d);
  };
  return { date: day(before), time: before ? clock(before) : null, to: { date: day(after), time: clock(after) } };
}

// Hands-free: speech reaches the brain only when it starts with the wake word, written the ways
// speech-to-text writes it ("Trishar", "Hey Trisha, …", "త్రిషా", "त्रिशा"). "Trishala" and a name
// said mid-sentence do not wake it.
const WAKE =
  /^(?:(?:hey|hi|hello|ok|okay|o)[\s,]+)?(?:trish(?:aa?r|aa?)|tri sha(?:r)?|త్రిష(?:ార్|ా|ర్)?|త్రిశా|त्रि(?:शार|षार|शा|षा)|திரிஷா|ത്രിഷ|തൃഷ)(?=[\s,.!?।:;-]|$)[\s,.!?।:;-]*/iu;
/** The request after the wake word; "" when only the name was said; null when there is no wake word. */
export const afterWake = (text: string): string | null => {
  const t = text.trim().normalize("NFC");
  const m = WAKE.exec(t);
  return m ? t.slice(m[0].length).trim() : null;
};

/** True when this phrase will go to Claude (so the page can play a short filler meanwhile). */
export const needsClaude = (text: string, now: Date) => claudeOn && !fast(text, now);

// Something to do in ERIX. With a list or reminder word beside it ("Ravi ki follow-up kosam call
// cheyyi", "… ani reminder message pampu") the phrase is still a request for ERIX, not Trishar's own list.
const ACTION = /\b(call|whatsapp|message|msg|note|stage|pampu|pampali|pampandi|pampinchu)\b|కాల్|వాట్సా?ప్|మెసేజ్|నోట్|స్టేజ్|పంప/;
/** A request for something only ERIX does: a WhatsApp, a call, a note, a stage. */
export const erixAction = (text: string) => ACTION.test(norm(text));

// "Can you hear me?", "Are you there?", "Hello", "Vintunnava?": the owner checks Trishar is listening.
const HELLO =
  /\b(?:can|could|do) you hear me\b|\b(?:are )?you there\b|\bare you listening\b|^(?:hello|hi|hey)\b|\b(?:vintunn?aa?vaa?|vinipist(?:ond|und)aa?|unnaa?vaa?)\b|వింటున్నా|వినిపిస్తుం|ఉన్నావా|హలో/;

/** The rules' answer when they are sure; null sends the message to Claude. */
export function fast(text: string, now: Date): Intent | null {
  const s = norm(text);
  const words = s.split(/\s+/).filter(Boolean).length;
  const it = rules(text, now);
  if (it.intent === "undo") return it; // the rule already takes only a whole undo phrase
  if (it.intent === "confirm" || it.intent === "cancel") return words <= 3 ? it : null;
  if (it.intent === "hello") return it; // short by rule, and "can you hear me or not" is still a hello
  if (NEG.test(s)) return null;
  if (ACTION.test(s)) return null;
  if (it.intent === "list_pending") return words <= 10 ? it : null;
  if (it.intent === "reminders") return words <= 14 ? it : null; // answered from the saved list, never guessed
  if (it.intent === "set_reminder") return it.date && it.time && words <= 14 ? it : null;
  return null;
}

// Demo rules. Telugu-script words sit outside \b because \b only knows ASCII letters.
export function rules(text: string, now: Date): Intent {
  const s = norm(text);
  const lang: Lang =
    /[ఀ-౿]/.test(s) ||
    /\b(evari|evaru|unnay|unnaru|unnav|vintunn|vinipist|teesey|chupinch|choopinch|undaa|undi\b|repu|ellundi|avunu|vaddu|pettu|petti|cheyyi|cheyandi|sare|ledu|gantala|udayam|sayantram|valla|vaalla|vaaram|cheppu|eeroju|repati|aalasya|gaduvu|venakki)/.test(s) ||
    // Whole words of typed Telugu that the list above misses: "Ravi ki message pampali".
    /\b(ki|ku|ni|lo|tho|oka|gurinchi|kosam|kavali|emiti|enti|pampu|pampali|pampandi|pampinchu|pampaku|pampoddu|cheyyali|cheyyandi|chesi|marchu|marchali|matladali)\b/.test(s)
      ? "te"
      : "en";
  const day = dayIn(s);
  const move = (REMIND.test(s) && !SET_WORD.test(s)) || /reschedul/.test(s) ? moving(s, now) : null;
  const intent: Intent["intent"] = undoPhrase(s)
    ? "undo"
    : move || (REMIND.test(s) && ASK_SAVED.test(s) && !SET_WORD.test(s))
    ? "reminders"
    : REMIND.test(s)
    ? "set_reminder"
    : /pending|follow|పెండింగ్|ఫాలో|baaki|బాకీ/.test(s)
      ? "list_pending"
      : /\b(no|nope|cancel|vaddu|don'?t|wait)\b|వద్దు|క్యాన్సిల్/.test(s)
        ? "cancel"
        : /\b(yes|yeah|yep|ok|okay|sure|haan|ha|avunu|avnu|sare|save|confirm|pettu)\b|అవును|సరే|ఓకే|హా|పెట్టు|సేవ్|యెస్/.test(s)
          ? "confirm"
          : HELLO.test(s) && !ACTION.test(s) && s.split(/\s+/).length <= 6
            ? "hello"
            : "unknown";
  // Which follow-ups a list asks for; other intents carry "all".
  const range: Range = intent !== "list_pending"
    ? "all"
    : /overdue|\blate\b|aalasya|gaduvu daa?ti|ఆలస్య|గడువు దాటి/.test(s) // గడువు alone is just "deadline"
    ? "overdue"
    : /week|vaaram|వారం/.test(s)
      ? "week"
      : day === 1
        ? "tomorrow"
        : day === 0
          ? "today"
          : "all";
  const date = day === null ? null : istDate(now, day);
  if (intent === "reminders" && move) return { intent, ...move, lang, range, remove: false };
  if (intent === "reminders") return { intent, date, time: null, lang, range, remove: REMOVE_WORD.test(s) };
  return { intent, date, time: clock(s), lang, range };
}

// Spoken hours, longest first so పదకొండు is not read as పది.
const HOUR_WORDS: [RegExp, number][] = [
  [/pannendu|పన్నెండు|twelve/, 12], [/padakondu|పదకొండు|eleven/, 11], [/padi|పది|\bten\b/, 10],
  [/tommidi|తొమ్మిది|nine/, 9], [/enimidi|ఎనిమిది|eight/, 8], [/\bedu|ఏడు|seven/, 7], [/\baaru|ఆరు|\bsix\b/, 6],
  [/aidu|ఐదు|five/, 5], [/nalugu|నాలుగు|four/, 4], [/moodu|mudu|మూడు|three/, 3], [/rendu|రెండు|\btwo\b/, 2],
  [/okati|onti|ఒకటి|ఒంటి|\bone\b/, 1],
];
const TIME_CUE = /gant|గంట|nnara|న్నర|o'?clock|\b[ap]\.?m\b|morning|evening|afternoon|night|udayam|sayantram|madhyahnam|ratri|ఉదయం|సాయంత్రం|మధ్యాహ్నం|రాత్రి|\bat\b/;

// Shop hours: a bare "10" means 10 am and a bare "4" means 4 pm.
export function clock(s: string): string | null {
  const hits = [...s.matchAll(/(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m|p\.?m)?/g)].filter(
    (m) => Number(m[1]) <= 23 && Number(m[2] ?? 0) <= 59,
  );
  const m = hits.find((h) => h[3]) ?? hits.at(-1);
  let h: number;
  let min = 0;
  let marker: string | undefined;
  if (m) {
    h = Number(m[1]);
    min = Number(m[2] ?? 0);
    marker = m[3];
  } else {
    // Number words count only next to a time word, so "one customer" is not 1 pm.
    const word = TIME_CUE.test(s) ? HOUR_WORDS.find(([re]) => re.test(s)) : undefined;
    if (!word) return null;
    h = word[1];
    if (/nnara|న్నర|half past|thirty/.test(s)) min = 30;
  }
  const pm = marker?.startsWith("p") || /afternoon|evening|night|sayantram|madhyahnam|ratri|సాయంత్రం|మధ్యాహ్నం|రాత్రి|ఈవినింగ్|నైట్/.test(s);
  const am = marker?.startsWith("a") || /morning|udayam|ఉదయం|మార్నింగ్/.test(s);
  if (pm && h < 12) h += 12;
  else if (am && h === 12) h = 0;
  else if (!am && !pm && h >= 1 && h <= 6) h += 12;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}
