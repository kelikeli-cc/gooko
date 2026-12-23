// The language a person writes in, so every conversation of theirs answers in it even when tool output, notes, session
// reports and summaries around the reply are in another one (models drift to English there, most after a compaction).
// The person may name it (`replyLanguage` in their settings); otherwise it comes from their own last messages.

import { ATTACHMENT_ONLY_TEXT } from "./files/user-entry.ts";
import type { GookoHome } from "./home.ts";
import { type ClientLanguage, clientLanguage } from "./local-text.ts";
import { mainOf } from "./people.ts";
import { loadPersonSettings, savePersonSettings } from "./settings.ts";
import { withoutFencedBlocks } from "./shared/markdown-fences.ts";
import type { ConversationRow, Store } from "./store.ts";

/** The person's own words in a message: without Gooko's attachment block and markers, code, links, paths and quotes. */
export function ownWords(message: string): string {
  let text = message;
  const attached = text.search(/\n*Attached (?:files|images) saved on host:/);
  if (attached >= 0) text = text.slice(0, attached);
  text = withoutFencedBlocks(text)
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, " ")
    .replace(/(?:~|\.{1,2})?(?:\/[\w.@%+~-]+){2,}\/?/g, " ")
    .split("\n")
    .filter((line) => !/^\s*(?:>|\$ )/.test(line))
    .join("\n")
    .trim();
  return (Object.values(ATTACHMENT_ONLY_TEXT) as string[]).includes(text) ? "" : text;
}

const count = (text: string, pattern: RegExp): number => text.match(pattern)?.length ?? 0;

// Characters that differ between the two ways of writing Chinese, the same word at the same place in both strings.
const SIMPLIFIED = "这们个来时说为会过还发后对没开问么样认实种机话电经关进长头书车门东间难让请动听网点钱写读买卖业气爱";
const TRADITIONAL = "這們個來時說為會過還發後對沒開問麼樣認實種機話電經關進長頭書車門東間難讓請動聽網點錢寫讀買賣業氣愛";

// Short, frequent words that tell the common Latin- and Cyrillic-script languages apart.
const WORDS: Readonly<Record<string, ReadonlySet<string>>> = {
  English: new Set(
    "the and is are was to of you it this that in for with on can please what how we my be not do does have just use make let should".split(" "),
  ),
  Spanish: new Set("el los las que es por para con una pero como más está esto hay muy también gracias puedes quiero hacer".split(" ")),
  French: new Set("le les des est et je tu vous une pas pour avec ce cette dans sur mais merci oui peux faire".split(" ")),
  German: new Set("der die das und ist ich du nicht ein eine mit zu auf für es wir bitte auch noch kannst den dem".split(" ")),
  Portuguese: new Set("os que é não um uma para com por do da em você isso mas obrigado também está fazer".split(" ")),
  Italian: new Set("il gli che di è non un una per con sono questo ma anche grazie puoi della del fare".split(" ")),
  Dutch: new Set("de het een en van ik je niet dat op zijn met voor maar ook kun kunt alsjeblieft even graag wat".split(" ")),
  Russian: new Set("и в не на что я с это как а то по но он мне все можно пожалуйста".split(" ")),
};
const MARKS: readonly [RegExp, string][] = [
  [/[ñ¿¡]/i, "Spanish"],
  [/[ãõ]/i, "Portuguese"],
  [/ß/, "German"],
  [/œ/i, "French"],
];

function byWords(text: string, script: "Latin" | "Cyrillic"): string | undefined {
  const words = text.toLowerCase().match(/[\p{L}]+(?:['’][\p{L}]+)?/gu) ?? [];
  const scores = new Map<string, number>();
  for (const [language, set] of Object.entries(WORDS)) {
    if ((language === "Russian") !== (script === "Cyrillic")) continue;
    scores.set(language, words.filter((word) => set.has(word)).length);
  }
  if (script === "Latin") for (const [mark, language] of MARKS) if (mark.test(text)) scores.set(language, (scores.get(language) ?? 0) + 2);
  const ranked = [...scores].sort((a, b) => b[1] - a[1]);
  const [first, second] = ranked;
  if (!first || first[1] < 2 || (second && second[1] >= first[1])) return undefined;
  return first[0];
}

/**
 * The language a message is written in, when its own words are enough to tell (a few words at least); undefined for
 * short ones ("ok", "继续"), pasted material, and languages this does not know (the line then names none).
 */
export function detectLanguage(message: string): string | undefined {
  const text = ownWords(message);
  const han = count(text, /\p{Script=Han}/gu);
  const kana = count(text, /[\p{Script=Hiragana}\p{Script=Katakana}]/gu);
  // Rough words per script: a CJK word is one or two characters, an alphabetic one four or five letters. Latin comes
  // last: people writing in another script mix in English terms, so a message with enough of that script is in it.
  const scripts: [string, number][] = [
    ["cjk", (han + kana) / 1.5],
    ["Korean", count(text, /\p{Script=Hangul}/gu) / 2],
    ["Thai", count(text, /\p{Script=Thai}/gu) / 4],
    ["arabic", count(text, /\p{Script=Arabic}/gu) / 4],
    ["Hebrew", count(text, /\p{Script=Hebrew}/gu) / 4],
    ["Greek", count(text, /\p{Script=Greek}/gu) / 5],
    ["Cyrillic", count(text, /\p{Script=Cyrillic}/gu) / 5],
    ["devanagari", count(text, /\p{Script=Devanagari}/gu) / 4],
  ];
  const best = scripts.reduce((a, b) => (b[1] > a[1] ? b : a));
  const [script, words] = best[1] >= 2.5 ? best : ["Latin", count(text, /\p{Script=Latin}+/gu)];
  if (words < 2.5) return undefined;
  if (script === "cjk") {
    if (kana >= 2) return "Japanese";
    const simplified = [...text].filter((ch) => SIMPLIFIED.includes(ch)).length;
    const traditional = [...text].filter((ch) => TRADITIONAL.includes(ch)).length;
    return simplified > traditional ? "Simplified Chinese" : traditional > simplified ? "Traditional Chinese" : "Chinese";
  }
  // Urdu writes Persian's letters too: its own ones decide first.
  if (script === "arabic") return /[ٹڈڑںےھ]/.test(text) ? "Urdu" : /[پچژگکی]/.test(text) ? "Persian" : "Arabic";
  // Hindi, Marathi and Nepali share the script: rather no name than a wrong one.
  if (script === "devanagari") return undefined;
  if (script === "Latin" || script === "Cyrillic") return byWords(text, script);
  return script;
}

export interface LanguageVote {
  readonly language: string;
  readonly weight: number;
}

const VOTES = 5;

/** The language most of the recent votes name (the latest wins a tie); a plain "Chinese" counts for the variant seen. */
export function pickLanguage(votes: readonly LanguageVote[]): string | undefined {
  const variants = votes.filter((v) => v.language.endsWith(" Chinese")).map((v) => v.language);
  const tally = new Map<string, number>();
  votes.forEach((vote, index) => {
    const language = vote.language === "Chinese" && variants.length ? variants[variants.length - 1]! : vote.language;
    // A hundredth per position: the later of two equal tallies wins.
    tally.set(language, (tally.get(language) ?? 0) + vote.weight + index / 100);
  });
  return [...tally].sort((a, b) => b[1] - a[1])[0]?.[0];
}

const votesKey = (userId: string) => `reply-language:${userId}`;

function loadVotes(store: Store, userId: string): LanguageVote[] | undefined {
  const raw = store.kvGet(votesKey(userId));
  if (raw === undefined) return undefined;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is LanguageVote => typeof v?.language === "string" && typeof v?.weight === "number").slice(-VOTES) : [];
  } catch {
    return [];
  }
}

/**
 * The first time: the person's latest messages in their Gooko's conversation, so the language is known before they
 * write again (a wake-up right after an update).
 */
function backfill(store: Store, userId: string): LanguageVote[] {
  const votes: LanguageVote[] = [];
  const rows = store.latestUserMessages(mainOf(userId), 30);
  const cmdMeta = store.commandMetaBatch(rows.map((r) => r.commandKey ?? ""));
  for (const row of rows) {
    if ((row.origin && row.origin !== "owner") || (row.intent && row.intent !== "chat")) continue;
    const cmdMessage = row.commandKey ? cmdMeta.get(row.commandKey)?.commandMessage : undefined;
    const content = (row.entry as { message?: { content?: unknown } }).message?.content;
    const text =
      cmdMessage ??
      (typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content.map((c: { type?: string; text?: string }) => (c?.type === "text" ? (c.text ?? "") : "")).join("\n")
          : "");
    const language = detectLanguage(text);
    if (language) votes.push({ language, weight: 2 });
  }
  return votes.slice(-VOTES);
}

/** A message the person typed themselves (not one an assistant or a routine sent) in one of their conversations. */
export function noteOwnMessage(store: Store, userId: string, kind: ConversationRow["kind"], message: string): void {
  if (kind === "run" || message.startsWith("<!--gooko:cmd")) return;
  const language = detectLanguage(message);
  if (!language) return;
  const votes = loadVotes(store, userId) ?? backfill(store, userId);
  // What they write to their assistants counts more than a line in a coding session (often pasted or technical).
  votes.push({ language, weight: kind === "session" ? 1 : 2 });
  store.kvSet(votesKey(userId), JSON.stringify(votes.slice(-VOTES)));
}

/** The language to answer this person in: the one they set, else the one they write in; undefined when not known. */
export function replyLanguageOf(home: Pick<GookoHome, "root">, store: Store, userId: string): string | undefined {
  const chosen = loadPersonSettings(home, userId).replyLanguage;
  if (chosen) return chosen;
  let votes = loadVotes(store, userId);
  if (votes === undefined) {
    votes = backfill(store, userId);
    store.kvSet(votesKey(userId), JSON.stringify(votes));
  }
  return pickLanguage(votes);
}

const uiLangKey = (userId: string) => `ui_language:${userId}`;

/** Records the language a person's client UI reported, so background notices match their app language before chat history exists. */
export function noteClientLanguage(store: Store, userId: string, language: ClientLanguage | undefined): void {
  if (!language) return;
  if (store.kvGet(uiLangKey(userId)) !== language) store.kvSet(uiLangKey(userId), language);
}

/** Last UI language reported by any of this person's connected clients, if known. */
export const clientUiLanguage = (store: Store, userId: string): ClientLanguage | undefined => clientLanguage(store.kvGet(uiLangKey(userId)));

/**
 * The language of a first greeting: nothing was written yet, and Gooko's home was made before an app connected, so what
 * the app is shown in decides. Undefined when no app said.
 */
export function greetingLanguage(home: Pick<GookoHome, "root">, store: Store, userId: string): string | undefined {
  const ui = clientUiLanguage(store, userId);
  return replyLanguageOf(home, store, userId) ?? (ui === "zh-CN" ? "Simplified Chinese" : ui === "en" ? "English" : undefined);
}

/** The language Gooko's own words to this person come in (notices, statuses): explicit reply language, else chat language, else app UI language. */
export function personLanguage(home: Pick<GookoHome, "root">, store: Store, userId: string): ClientLanguage {
  const inferred = replyLanguageOf(home, store, userId);
  if (inferred) {
    if (/chinese|中文/i.test(inferred)) return "zh-CN";
    if (/english|英文|英语/i.test(inferred)) return "en";
  }
  return clientUiLanguage(store, userId) ?? "en";
}

/** A named language as it goes into a prompt line: one line, short. */
const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim().slice(0, 60);

/** The language a person named (`save_user_context`'s reply_language): saved; "" goes back to the one they write in. */
export function saveReplyLanguage(home: Pick<GookoHome, "root">, userId: string, value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error("reply_language must be a string");
  const language = oneLine(value);
  savePersonSettings(home, userId, { replyLanguage: language || undefined });
  return language;
}
