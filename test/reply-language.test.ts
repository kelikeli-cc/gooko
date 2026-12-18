// Which language a person is answered in (src/reply-language.ts) and the line that names it every turn.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { delegatedFollowUpLine, replyLanguageLine } from "../extensions/client-context.ts";
import { summaryRequest } from "../extensions/long-term-summary.ts";
import { ATTACHMENT_ONLY_TEXT } from "../src/files/user-entry.ts";
import { formatCommandKeyMarker } from "../src/gooko/input-format.ts";
import { detectLanguage, noteOwnMessage, ownWords, pickLanguage, replyLanguageOf, saveReplyLanguage } from "../src/reply-language.ts";
import { savePersonSettings } from "../src/settings.ts";
import { scratch, TEST_MAIN, TEST_USER, testHome, testStore } from "./helpers.ts";

test("a message's language comes from the person's own words, not from what Gooko or a paste adds", () => {
  const withFiles = `看看这个版本的效果\n\nAttached files saved on host:\n- a.zip (application/zip, 10 bytes): /tmp/a.zip`;
  assert.equal(detectLanguage(withFiles), "Simplified Chinese");
  // Only attachments: Gooko's placeholder is not the person writing.
  assert.equal(ownWords(ATTACHMENT_ONLY_TEXT.images), "");
  // English terms, code and a pasted log inside a Chinese message.
  assert.equal(
    detectLanguage("这个报错怎么回事？\n```\nError: Cannot find module 'foo' in the build of the app\n```\n跑 `pnpm check` 也不行"),
    "Simplified Chinese",
  );
  assert.equal(detectLanguage("登录页的样式有点乱，PR #12 merge 之前再看看 header 的 padding"), "Simplified Chinese");
  assert.equal(detectLanguage("這個版本的效果還不錯，請幫我看看"), "Traditional Chinese");
  assert.equal(detectLanguage("このバージョンを確認してください"), "Japanese");
  assert.equal(detectLanguage("이 버전 좀 확인해 주세요"), "Korean");
  assert.equal(detectLanguage("Can you check whether the build is green and merge it?"), "English");
  assert.equal(detectLanguage("¿Puedes revisar si la build está bien y hacer el merge?"), "Spanish");
  assert.equal(detectLanguage("Kannst du bitte prüfen, ob der Build grün ist?"), "German");
  assert.equal(detectLanguage("Peux-tu vérifier si le build est vert et le fusionner pour moi ?"), "French");
  assert.equal(detectLanguage("Kun je even kijken of de build groen is?"), "Dutch");
  assert.equal(detectLanguage("کیا آپ یہ دیکھ سکتے ہیں کہ بلڈ ٹھیک ہے؟"), "Urdu");
  assert.equal(detectLanguage("می‌توانی بررسی کنی که بیلد درست است؟"), "Persian");
  assert.equal(detectLanguage("هل يمكنك التحقق من أن البناء يعمل؟"), "Arabic");
  assert.equal(detectLanguage("Можно проверить, что сборка прошла и все тесты зелёные?"), "Russian");
  // Too short to tell, an assistant's answer card, a quote: no vote.
  for (const short of ["继续", "停止", "ok", "thanks!", "> The build failed because of the cache\n"]) assert.equal(detectLanguage(short), undefined, short);
  // A language this does not know gets no name (the line then says "the one they write in").
  assert.equal(detectLanguage("Voitko tarkistaa onko build vihreä?"), undefined);
});

test("the recent votes decide, the person's assistants count more than a line in a session", () => {
  assert.equal(pickLanguage([]), undefined);
  assert.equal(
    pickLanguage([
      { language: "Simplified Chinese", weight: 2 },
      { language: "English", weight: 1 },
    ]),
    "Simplified Chinese",
  );
  // A plain "Chinese" counts for the variant they use.
  assert.equal(
    pickLanguage([
      { language: "Traditional Chinese", weight: 2 },
      { language: "Chinese", weight: 2 },
      { language: "English", weight: 2 },
    ]),
    "Traditional Chinese",
  );
  // A tie goes to the latest.
  assert.equal(
    pickLanguage([
      { language: "English", weight: 2 },
      { language: "Spanish", weight: 2 },
    ]),
    "Spanish",
  );
});

test("the language is kept per person, learned from their Gooko's history first, and a named one wins", () => {
  const root = scratch("reply-language");
  const home = testHome(root);
  const store = testStore(join(root, "app.sqlite"));
  store.upsertConversation({ id: TEST_MAIN, kind: "main", cwd: root, title: "Gooko", userId: TEST_USER, ownerConversation: TEST_MAIN });
  const say = (id: string, role: string, text: string) => ({ type: "message", id, message: { role, content: [{ type: "text", text }] } });
  store.recordCommand(
    "k-peer-lang",
    TEST_MAIN,
    { type: "prompt", message: "Please review the PR and merge it when green." },
    { origin: "assistant:peer_1", intent: "peer" },
  );
  store.appendEntries(TEST_MAIN, [
    say("m1", "user", "帮我把网站的加载动画做一下"),
    say("m2", "assistant", "Sure, I'll start the loading animation now and report back."),
    say("m3", "user", formatCommandKeyMarker("k-peer-lang", "Please review the PR and merge it when green.")),
    say("m4", "user", "Hi there, please check the logs of the build and tell me why it failed"),
    say("m5", "user", "好的，就用这个版本吧"),
    // A long tool chain after their last message does not hide it.
    ...Array.from({ length: 500 }, (_, i) => say(`t${i}`, i % 2 ? "toolResult" : "assistant", "Ran the build and the tests again.")),
  ]);
  // Before they write again (a wake-up right after an update), from their own messages there.
  assert.equal(replyLanguageOf(home, store, TEST_USER), "Simplified Chinese");
  // A routine's or an assistant's message is not theirs.
  noteOwnMessage(store, TEST_USER, "run", "Please write the weekly report for the team");
  noteOwnMessage(store, TEST_USER, "session", "Can you rerun the tests and paste the output here?");
  assert.equal(replyLanguageOf(home, store, TEST_USER), "Simplified Chinese");
  for (let i = 0; i < 3; i += 1) noteOwnMessage(store, TEST_USER, "main", "Let's switch to English from now on, it is fine for me");
  assert.equal(replyLanguageOf(home, store, TEST_USER), "English");
  assert.equal(saveReplyLanguage(home, TEST_USER, "  Japanese\n(polite)  "), "Japanese (polite)");
  assert.equal(replyLanguageOf(home, store, TEST_USER), "Japanese (polite)");
  savePersonSettings(home, TEST_USER, { replyLanguage: undefined });
  assert.equal(replyLanguageOf(home, store, TEST_USER), "English");
  store.close();
});

test("the per-turn line and the compaction summary name the language, or the person's own when unknown", () => {
  assert.match(replyLanguageLine("Simplified Chinese"), /^Reply language \(what you write to your person\): Simplified Chinese, unless they ask for another\./);
  assert.match(replyLanguageLine(undefined), /^Reply language \(what you write to your person\): the one they write in themselves;/);
  assert.equal(delegatedFollowUpLine(undefined), undefined);
  assert.match(delegatedFollowUpLine("Gooko") ?? "", /sent back to @Gooko automatically.*do not call send_to_assistant to report back to @Gooko/);
  const request = (language?: string) =>
    summaryRequest({ messagesToSummarize: [], turnPrefixMessages: [], isSplitTurn: false, previousSummary: "## Goal\nx" }, { today: "2026-12-02", language });
  assert.match(request("Korean"), /Write in Korean, also what you carry over from a checkpoint in another language/);
  assert.match(request(), /Write in the language the person writes in themselves/);
  assert.match(request("Korean"), /replies to the person are in Korean/);
  // `## To remember` is read back by its English heading.
  assert.match(request("Korean"), /keep the headings as given/);
});
