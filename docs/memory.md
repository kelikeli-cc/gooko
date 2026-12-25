# How long-term conversations remember

This applies to each person's Gooko and their assistants (coding sessions and routines work as before). It draws on
what OpenClaw, Hermes, Claude Code and T3 Code do (researched 2026-12-01).

## Principles

- Context is not memory. What lasts lives in `memory/` and `USER.md`; the context holds only what is being talked
  about lately.
- Compacting is not forgetting: the gist goes into the summary and into memory, and the original messages stay, to be
  looked up at any time.
- Keep only what changes how things are done later: preferences and corrections (with the reason), decisions that
  stay in force, stable facts about people and systems, pitfalls met, and where to look (which ticket or document).
  Not kept: how far a task has got, a one-off decision inside one piece of work, snapshots that change (prices,
  statuses, which episode someone is on), what can be looked up, proposals that were not taken, and hearsay. Keeping
  nothing is a normal outcome. Search `memory/` before writing; one thing lives in one place. The reminder before
  compaction, `## To remember` and the tidy-up use the same standard (`MEMORY_WORTH`, `src/shared/memory-notes.ts`),
  and the home templates (`templates/assistant/`) are written to it too (after Codex's bar for writing and Claude
  Code's memory types, 2026-12-05).
- The person does not notice any of it: the interface still shows every message and leaves no mark where a
  compaction happened (the summary is for the assistant). The summary is written while they go on talking (see When to
  compact); the compacting state appears only when someone is waiting for it (the turn is still running, or a message
  was sent during the compaction). Coding sessions still show the mark and
  the state.

## Layers

1. **Related memory comes with each turn** (`src/memory/related.ts`, `extensions/long-term-memory.ts`). When Gooko or
   an assistant gets a message from its person or from another assistant (a `user` turn of `before_agent_start`;
   wakes, routines, coding sessions and runs do not trigger it), that message is used to search the conversation's
   own home's `memory/` (including `conversation-notes.md`, excluding `## History`). The search picks the rare words
   of the whole message (common and high-frequency words are filtered out) and requires a minimum number of matched
   words, IDF and BM25; below that, nothing comes. At most 4 passages, at most 600 characters each and 2,400 in all,
   at most 2 per file, are attached to that turn as a hidden trailing message (`gooko-memory-recall`; the system
   prompt is not changed, which protects the cache). The same passage comes at most once per compaction cycle (the
   record resets after a compaction). The record is kept on the session itself, so it outlives the Pi process: each
   recall message carries the keys of its passages (`details.keys`, not sent to the model), and when Pi starts on a
   session (a conversation resumed after its idle process was stopped, a reload) or moves to another branch of it,
   the record is read back from the recall messages after the branch's last compaction (`recalledKeysOf`; recall
   messages from before 2026-12-21 carry no keys and do not count). `memoryRecall.enabled: false` in settings turns it off (on by default; the owner's switch in Settings →
   General → Memory).
2. **What to remember is captured once the conversation is quiet** (`src/memory/capture.ts`). After the person has
   sent a new message, once the conversation has been idle for 3 minutes, or once 10 new messages from the person
   have piled up and it is between turns, a tool-less background run starts (by default with the assistant's own
   model, `low` thinking, a 3-minute timeout). It reads the conversation since the last capture mark
   (`capture:seq:<id>`), oldest first: at most 40 messages, about 16,000 characters, each message cut at 2,000; only
   the person's messages, other assistants' messages and the assistant's final replies. It pulls out corrections,
   preferences, decisions and dated plans (anything about the person needs the person's own words behind it). It
   appends them to `memory/conversation-notes.md` as `- YYYY-MM-DD … [#seq]` in a commit of their own (at most 6
   lines, at most 300 characters each; a capture with anything shaped like a secret is dropped whole).
   - **Nothing unread is skipped**: the mark moves to the last message the model was shown, not to the newest
     message stored. When more is left (a stretch longer than the budget: ten questions each answered at length), the
     conversation is captured again right after, from where the last run stopped; the 10-minute spacing below does not
     hold that run back, a busy conversation still does. A stretch with no message of the person's in it is passed
     over without a run. What is cut off a single message past its first 2,000 characters is not read again: an
     accepted limit. Until 2026-12-21 the capture kept the newest 16,000 characters and moved its mark past all of it,
     so the oldest of a long stretch were never read.
   - **Sources**: each line of the conversation given to the model carries its message number
     (`[2026-12-14 #8638] …`), and each note ends with the numbers it rests on, such as `[#8638]` or
     `[#8638, #8646]` (square brackets, because `(#123)` is how PRs and issues are written and would be misread).
     Numbers that are not in the stretch of conversation the model saw are removed, and at most the 3 newest stay; a
     shortened note keeps its sources. Sources are not part of a note's text: deduplication, the fingerprints in
     `.notes-seen` and the tidy-up's recognition of a rewritten note all ignore them, and a search of `memory/` does
     not treat `#8638` as a word (otherwise mentioning PR #8638 would bring up unrelated memories). The tidy-up uses
     them to check notes against the original words (below); they stay when a note is filed into a topic file, so
     `read_history` can find the original words later.
   - **What memory already holds**: the same search as layer 1 (`related`) runs with each message of the stretch
     against `memory/` (without the notes file, which is given whole), passages found by more messages first, at
     most 4 per message and 4,000 characters in all, given to the model as `<memory-related>`. What is already written
     is not noted again. When the conversation stops, changes, replaces or corrects something memory holds (a routine
     turned off or moved to another time, a rule or an owner changed, a problem fixed so the workaround is no longer
     needed), the new state is noted along with what it replaces. Such lines look like "status", but unnoted, memory
     keeps saying the old thing. The cause: in an evaluation, memory still said a routine that had been stopped ran
     every day. On the day it was stopped the assistant said "it is stopped", and capture took that for a status
     snapshot and did not note it (2026-12-16).

   Two captures of one conversation are at least 10 minutes apart. It does not run when usage is near its limit, when
   the account is disabled, or during an update hold. It is silent throughout; after 3 failures in a row it leaves a
   note. `memoryCapture.enabled` / `model` / `thinking` in settings control it (`enabled` is also the owner's switch in
   Settings → General → Memory).
3. **Memory is written before compaction**: when the context reaches 90% of the compaction point, the next user turn
   carries a hidden reminder to write what is worth keeping into `memory/`.
4. **A compaction writes the current state, not a log** (`extensions/long-term-summary.ts`,
   `extensions/long-term-memory.ts`). Every compaction of a long-term conversation (after a turn, the idle tidy, Pi's
   own threshold, a manual `/compact`) gets its summary written by Gooko in `session_before_compact`, not by Pi. Pi's
   summary is designed for coding tasks: an update must keep everything of the previous one, and it merges in the
   list of files read and changed each time, so in a conversation that never ends it only grows, and every request
   carries it (the file list is a sizeable part). Gooko's summary has sections by current state:
   - `## Open`: what is unfinished, promised and not done, waiting on someone, or dated in the future, and unsettled
     matters of health or money. Nothing is cut to save space; an item goes only when a later message says it is done
     or dropped.
   - `## Unanswered`: what the assistant brought up by itself and goes on only if the person says so (an offer, a
     draft left to send, "did you do it?"), each line with the day it was last put to them. The model sorts, the code
     takes out: a line nobody took up for 5 days goes (`withoutLapsed`, `UNANSWERED_DAYS`, as long as an unanswered
     suggestion lives), one without a date counts from today, and one dated ahead by mistake stays until
     that is past too. The messages stay findable.
   - `## Settled`: what was finished, decided or cancelled, newest first, one line each: how it ended and the exact
     value that came of it. No age limit: only the budget pushes the oldest lines out.
   - `## Standing`: preferences, corrections (with reasons) and rules that still govern the conversation, and limits
     and pitfalls found along the way (a permission it lacks, how a tool has to be worked around).
   - `## Reference`: exact values unfinished work needs (ids, addresses, paths, error text as written).
   - `## Current turn`: only when the cut falls inside a turn: what this turn asked and how far it has got.

   **A checkpoint after the first is brought up to date, not written anew** (since 2026-12-25,
   `extensions/checkpoint-changes.ts`). The model gets the previous one with its lines numbered and answers with the
   changes only (`ADD`, `SET`, `MOVE`, `DEL`); a line it does not mention stays word for word. A reply that is anything
   else is not guessed at: the whole checkpoint is asked for, as it is after a summary of Pi's own. Written anew, a
   checkpoint lost lines without a word. The last three compactions of two busy conversations were replayed both ways:
   in the first one alone, the whole one dropped several open items, one with a date ahead, none of which any
   message had finished. The changes took 53 to 78 seconds instead of 99 to 128.
   Its lines stay until something is said about them, so a checkpoint more than half over the budget comes with one more
   request: to join the lines about one matter, by name. Over four compactions in a row one conversation's open items
   went from about 100 to 73 and the other's from 60 to 43, while each checkpoint grew by about 2,000 characters a time,
   to 28,000 and 31,000: watch `details.size`. No reply had to be asked for again in full. A checkpoint from before there was the heading Unanswered is sorted line by line the first time.

   The budget is about 16,000 characters (a Chinese, Japanese or Korean character counts as two, so about 8,000
   Chinese characters; `SUMMARY_BUDGET`). When it does not fit, the oldest Settled lines go first, then the oldest under
   Unanswered. A summary whose other sections (without Open and Current turn, which are never cut) are more than half over the budget by
   themselves is sent back to the model once to shorten; if it is still over, it is used anyway: a compaction never
   fails over size (the size is recorded in the compaction's `details.size`, and
   `scripts/usage-report.mjs` lists the median, maximum and latest summary size per conversation kind). Before the
   previous summary goes to the model for updating, its file list and the `## To remember` already saved are taken
   out; Gooko's summary carries no file list, so Pi does not carry one into the next compaction either. The
   instructions include today's date (the summary model does not know it), and the body is written in the person's
   language (the one `src/reply-language.ts` gives; headings stay as they are): an English summary is the largest
   piece of context before the first reply after a compaction and would pull later replies into English. The code
   takes the `## To remember` at the end of the summary out and, once the compaction is done, appends it by date to
   `memory/conversation-notes.md` (deduplicated); the stored summary does not keep it. Those lines are checked as the
   capture's are, in `saveRemembered`, which every writer of the notes file goes through: a line without a date at its
   start is no note (so `- (none)`, `- 暂无` or `- N/A` in any wording is nothing), a line shaped like a secret is
   dropped, a long one is clipped to 300 characters, and at most 20 are filed from one compaction; how many were
   dropped is logged (`memory-notes …`), never their text. A note the model wrapped onto a second line is joined
   back into one. In the request, a long tool result is cut to its start and its end (`extensions/result-ends.ts`, as
   the settle check does): Pi's own serializer keeps only its first 2,000 characters, and the id a call returned, an
   error or a command's last lines are at its end. Text inside the request's wrappers (`<conversation>`,
   `<current-turn>`, `<previous-checkpoint>`) that would close one is broken (`<\/conversation>`), so a message or a
   tool result cannot end the conversation early and pass as instructions. The request goes through Pi's
   model runtime (`ctx.modelRegistry`), with the same sign-in, address and proxy as the conversation itself. A
   failed request is retried once. When the model still gives no valid summary, this one compaction falls back to
   Pi's own summary (the log gets a `summary-fallback`): it is in Pi's format, not necessarily in the
   person's language, and has no `## To remember`, so what this stretch should remember rests on background capture
   (layer 2); the next compaction turns it into the format above. How often it fell back: the "summaries of Pi's own"
   column of `scripts/usage-report.mjs` (compactions from before this change count there too). The requests of a
   checkpoint that is not kept (it fell back, was given up, or the person pressed Stop while it was written) are still paid for:
   they are recorded as usage of kind `checkpoint-unused` (note `fallback` or `stopped`), counted in Settings → Usage
   and listed by `scripts/usage-report.mjs`; a kept one carries its usage on the compaction itself. A run the person
   stopped (`agent_settled` with `aborted`) starts no compaction after it, in a long-term conversation or a coding
   session: they are about to say what next, and would wait behind an uncached summary. The next run or the idle
   tidy compacts.

   The approach follows OpenClaw (the budget is stated in the request, a summary more than half over is rewritten, and
   the oldest Done lines go first when it does not fit) and Hermes (a summary of at most 10,000 tokens). Before release
   the latest compactions of real conversations were replayed (each new summary building on the previous new one,
   2026-12-10): summaries of Gooko and of assistants came out much shorter, no rewrite was triggered, and nearly every
   open item of the old summaries that carried a number, link or date was still there. Open is never cut, so the more
   unresolved items pile up, the longer the summary: when summaries grow, look there first. Until 2026-12-25 a summary
   half over the budget in all was rewritten. In two busy conversations Open alone had grown past the budget (60 and
   100 items), so 9 of 16 compactions were written twice, taking about 3.5 to 4 minutes instead of 2, and the second
   time shortened Standing, Settled and Reference, never Open.
   Most of those items were the assistant's own offers nobody had answered, finished work with a check left over, and
   what Gooko's task list or another assistant keeps already, so the headings tell them apart since then. Tried on the
   last compactions of the same two conversations: 60 open items became 48 and 11 unanswered, 100 became 83 and 17 in
   one run and 59 and 26 in another. Read through by hand, no item with a date ahead and none about health or money had left Open.
   Compared with pi-durable's own compaction (2026-12-24, deepseek-flash, nine made-up conversations compacted three
   times or once, questions with known answers, asked of the context alone). Coding sessions: Pi's summary, which Gooko
   uses, is as good, and better after three compactions. Long-term conversations: this checkpoint used to leave out what was
   finished more than three days ago, and scored about 10 points lower than pi-durable's. Without that rule they score
   the same, and this summary is about two thirds as long. When the assistant may search with `recall_history`, all of them
   come out about level. The two cut within a few messages of the same place.
5. **The original words can be found again**: an assistant has `recall_history` (search the original text in this
   conversation or in all of its person's conversations) and `read_history` (read around a position). It can search
   only its own person's conversations. The last line of the summary points to these two tools. A coding
   session has neither: its first turn after a compaction carries a hidden line that names its history file, which
   bash can search (`extensions/history-hint.ts`).
6. **Notes get tidied** (`src/memory/dream.ts`): the notes in `conversation-notes.md` are filed into topic files in
   `memory/` from time to time; see below.

## Tidying notes

Compaction and background capture only append to `conversation-notes.md`. Untidied, the notes keep piling up,
repeating the topic files and contradicting them. The tidy-up (called Dream elsewhere) files notes into topic files:
it merges each into the right file, turns relative dates into real dates, updates facts that were overturned (in
place; the old wording is deleted, the history is in git; a "to be confirmed" that the same batch confirms is
dropped), drops duplicates (including what `USER.md` already holds about the person) and notes that do not meet the
bar, and keeps in the notes those that fit no topic but are worth keeping. Plans, reviews and reminders whose date has
not come are not stale: they stay in the notes until the date passes. Lines left in the notes stay as written, with no
date conversion and no shortening (dates are converted only in what goes into topic files). Indented lines under a
note belong to that note and are filed or deleted with it; an indented line with no note above it counts as a note of
its own.

It also cleans the topic files themselves: lines that do not meet the bar or are out of date (events and reminders
whose time has passed, one-off tasks that are done, statuses a newer line replaced, old `## History`) are deleted, and
lines about the same thing are merged (across files too, kept in the file it belongs to). Records of finished work are
out of date too: dated lines that only say a PR was merged or shipped or which session it went to, "current state" or
"next steps" snapshots, review notes on merged PRs. A line that mixes these with something still useful (a decision, a
rule for later, a pitfall, where something is kept) is cut down to the useful part, in its own words. What is unclear
stays. At most a fifth is deleted in one pass, the rest waits for the next (the server's limit is 25%; a pass over it
is not applied at all). While the topic files together stay within 100,000 characters, the tidy-up sees them whole and
can find duplicates written in other files; above that it gets a list of headings and reads the relevant files first
(this costs about the same and finds fewer duplicates, so the threshold is generous). An existing `## History` section
in a file can still be searched, ranked last.

**Topic files have a budget, and a file over it is named for cleaning** (`pruneFocus`). Cleaning "on the way" is not
enough: the tidy-up almost never deletes lines, because its attention is on the new notes and the pass ends once all
edits are sent. Meanwhile the conversation itself also writes straight into `memory/`, including progress logs that
never pass the tidy-up's bar. So topic files only grew, and large files were mostly records of finished work such as
merged PRs. When one topic file is over 12,000 characters, the tidy-up gets one more explicit task: it is told the
file's name and asks of each line "a few months from now, without this line, would the assistant do worse, or have to
ask the person again?". Lines that fail are deleted, mixed ones cut down, repeats merged; when it deletes a line that
closed something, it also deletes older lines still waiting for it (otherwise a "waiting for review" stays behind and
becomes wrong).

- One file is named per pass. With several over budget they take turns (the least recently cleaned first, then the
  largest), recorded in kv under `dream:pruned:<conversation id>`. A pass that leaves the file exactly as it was
  records its fingerprint, and the file counts as clean: it is named again only after its content changes and a week
  has passed, or else a large file of real long-term facts would be gone through every night for one filed note. A
  file that lost lines comes round again in the next pass, until nothing is left to delete or it is back within
  budget. A pass with cleaning that failed (refused for deleting too much, a file changed during the tidy-up, a
  timeout) still counts as a turn; next time another file is named first.
- An automatic tidy-up names a file only on the day's first pass, and only between 04:00 and 09:00; with a file to
  clean, it runs even without new notes. `/gooko-dream` can do it at any time. A later first pass, and backlog passes
  during the day, only file notes: a pass with cleaning takes minutes, longer with many notes (so its timeout is 30
  minutes), and during the day the conversation is likely writing to that file, and a collision voids the whole pass.
- The limits stay: at most a fifth deleted per pass, the server's 25% check as before, one commit per pass, which can
  be reverted.
- The budget is per file, with no budget for all files together: a replay tried "when the total is over, clean every
  file in turn", and it went after lines in small personal files, a small gain for a large risk. A home with many
  files, none of them large, is not cleaned.
- Replay before changing the prompt or the budget: `node spikes/dream-replay.ts <home> [passes]` copies a home's
  `memory/` into a temporary home, runs the tidy-up with a real model (the same run, checks and commit) and prints
  which lines were deleted or changed, leaving the original alone. The replay before release (2026-12-13, opus): with
  a file over budget, the old prompt deleted no line; once the file was named, it deleted merged PRs, sessions handed
  out, to-dos of the time and duplicates across files. `high` deleted more than `medium`, and `medium` also deleted
  whole lines of data that carried a conclusion, so the default is `high`. The prompt used to say "deleting only a few
  lines shows you did not go through it carefully"; compared at `high` the same day, it was deleted: as many lines
  went without it.

References (researched 2026-12-13): Claude Code's dream has cleaning as a step of its own, and its index has a hard
limit of 200 lines / 25 KB, with a prompt to compact when it is nearly full; Hermes limits MEMORY.md to 2,200
characters and merges on the spot when it is full; Grok Build's dream explicitly drops "Current state" and "Next
steps" and rewrites task history into reusable rules; OpenClaw also has a 25% limit on losing old entries and a file
budget, and a failure leaves a visible trace; Codex retires memories by use (one not used for a long time is no longer
picked). What they share: a budget, and cleaning as a step of its own. Retiring by use is not done here: it would first
need a record of which memories came with each turn.

- **When**: the first time after 04:00 each day (after the server updates at 03:00), or when 30 new notes have piled
  up and the last pass was at least 12 hours ago. Only a conversation idle for 10 minutes is tidied. Sending
  `/gooko-dream` in a conversation tidies it at once and leaves a line with the result in the conversation when done
  (the desktop and iOS show the line as is; the result is kept in kv, and an undelivered one is sent again every 10
  minutes and after an update). An automatic tidy-up is silent; after 3 failures in a row it leaves a note for the
  conversation; each failure writes one line to the server log (conversation, run id, reason), and the transcript
  stays in that run's session folder. `memoryDream.enabled: false` in settings turns it off (also the owner's switch
  in Settings → General → Memory).
- **How**: each pass is one background run (`kind: "run"`). Its working directory is a copy of the home's `memory/`
  (in the run's own session folder), with only read/edit/write/ls; the bridge blocks paths outside the copy
  (`extensions/dream-guard.ts`; the conversation itself does not run in a sandbox); no bash, MCP, skills or browser.
  The prompt carries today's date and the person's `USER.md`, read-only. The model is by default the assistant's own,
  with `low` thinking (`high` for a pass that names a file to clean); the data terms and the sign-in follow the
  assistant. `memoryDream.model` / `memoryDream.thinking` change them.
- **Applied only after the server's checks**: no file deleted; no topic file over 8 lines, and not the topic files
  together (small ones included; one line less is allowed), lost more than 25%; notes only deleted, never changed;
  nothing that looks like a secret added. A note that was rewritten but can still be told apart is kept in its
  original wording, not the model's, and the pass is applied as usual; only one that cannot be told apart voids the
  pass. The test (`rewrittenFrom`, dates not counted): at least 60% of the line's adjacent character pairs are in one
  line of one original note and make up at least 30% of that line, no second note comes close, and what is left over
  does not come from another note (two notes merged into one line would lose one of them if taken for the other, so
  that is still refused). The cause: a pass once turned "in two days" in a reminder it kept into a date, the whole
  pass was voided with nothing in the log, and the next day's rerun lost the reminder (2026-12-12). Then it waits until
  the conversation is between turns and the commit after the previous turn is done too (otherwise its `git add -A`
  would take the tidy-up's files), checks that the conversation still exists, that those files did not change in the
  meantime, that the notes were only appended to, and that everything to write is a plain file (not a link or a
  folder), and only then writes back to the real directory; if a write or the commit fails, what was written is put
  back. If any step is wrong, nothing is applied and the notes stay as they are. An automatic pass that comes up
  checks idleness and limits again.
- **Notes are checked against the original words**: for new notes with sources, the server gives the tidy-up the
  matching original words as `<sources>` (marked as the person, another assistant or the assistant itself; messages a
  routine sent do not count; at most 1,500 characters each and 24,000 in all, the newest kept first when they do not
  fit). The tidy-up checks each note against them first: a note the words support is filed, with names, numbers,
  dates and wording the note got wrong corrected as it goes into the topic file (the copy left in the notes file stays
  word for word); a note the words do not support is dropped. Filed into a topic file, the sources stay at the end of
  that fact (at most the 3 newest when merging); sources already in topic files are left alone. Notes left by
  compaction have no sources and are handled as before.
- **Files over budget do not grow by filing**: topic files over 12,000 characters are listed in `<over-budget>`. A
  note filed into one of them either changes the fact it updates or joins the line it belongs to, in as few words as
  possible; a note that only adds detail that can be found again in a ticket, PR, document or the conversation itself
  is dropped. The cause: files over budget were swollen mostly by notes the tidy-up had filed, and the nightly cleaning
  deleted less than filing added (found 2026-12-16).
- **Each note is used once**: processed notes are removed from `conversation-notes.md` (lines appended during the
  tidy-up stay), and their fingerprints go into `memory/.notes-seen`. A stored summary has no `## To remember`, so a
  compaction does not see the previous one's, and its instructions ask only for what is in the new messages. Old
  summaries from before this change still carry those lines; when a compaction reads them, `saveRemembered` does not
  write back a fingerprint it has already seen.
- **One commit per pass**: the result is one commit in the home's git (`gooko: dream: …`, holding only the files this
  pass wrote), which can be reverted directly.

## Searching memory/

`recall_history` also searches the topic files in `memory/` (`src/memory/search-index.ts`). Files are cut into chunks
by list item and paragraph, each with the file's title and the heading it sits under, and tokenized the same way as
conversation history (CJK bigrams, BM25). It returns `memories` (file, line, heading) and `matches` (conversation
text). Old wording under `## History` (or `历史`, "history" in Chinese) ranks last and is marked `superseded`. When
fewer than 3 chunks contain every word, it runs an OR over the same bigrams and adds chunks that match some of them
(with 3 or more bigrams, at least 2 must match), ranked after and marked `partial`. For example, the query `证书到期`
("certificate due") contains the bigram `书到`, which the note `证书 2027-03 到期` ("certificate due 2027-03")
does not, so only the OR finds that note. Full-width letters and digits (`ＡＰＩ`) are indexed and matched as half-width, and CJK text is checked piece
by piece against English and punctuation next to it (`修复OAuth登录` finds `修复 OAuth 登录`, "fix OAuth login"). The
files are the truth: before each search the homes to search are synced by size and modification time, so what was
just written is found and what was deleted no longer shows. By default only the conversation's own `memory/` is
searched; with `everywhere`, the person's other assistants' too (with full paths), never anyone else's. `memory/`
itself and links inside it are not followed.

## How well it remembers (evaluation)

Before and after changing any layer of memory (capture, tidy-up, related memory each turn, what is injected at the
start), measure with the same set of questions whether the answers are right, rather than only how many lines the
tidy-up deleted (`spikes/memory-eval.ts`). The questions come from the conversation's own history: things the person
said or settled weeks ago, each with the answer the history gives and its source (message number), grouped as in
LongMemEval: preferences, facts, facts changed later (only the current value counts), time, pitfalls, questions that
need several places put together, and things never said (only "I don't know" is right).

- `export <conversation id> <dir>`: a read-only copy of the conversation home's `memory/` and the person's and the
  assistant's messages (one file per day, replies cut at 2,000 characters).
- `mine <dir>`: a model proposes candidate questions from the messages (with sources); a person checks each against
  the original, corrects the answer and puts it into `questions.json`. Questions and answers hold the person's data:
  they stay on the host, never in the repository.
- `run <dir>`: answers with the conversation's model, in the situation of a new turn after a compaction, under three
  conditions: `inject` (only the `<gooko-memory>` file list and the related passages that came with the turn; no file
  can be opened), `memory` (it can also read, list and grep a copy of `memory/`) and `history` (the raw message files
  as well, as if querying the raw log as a file system). Another model judges each answer against the expected one.
  `rejudge` judges again after answers were changed, without answering again.

What the first baseline showed (2026-12-16, opus answering, sonnet judging): accuracy goes `inject` < `memory` <
`history`, and so do the tokens spent; questions where no related passage came along were mostly answered wrong.
`memory` mostly got "facts changed later" and "time" wrong: memory still held the old state (a stopped routine still
listed as running), or the tidy-up had deleted "the problem is fixed" together with the old workaround, leaving only
an earlier "this should be fixed". A set usually has a few dozen questions, so a few percentage points are noise, and
the judge model sometimes changes its verdict on the same answer: compare changes on the same set and look at which
questions went wrong, not only at the total.

- **Replay**: `node spikes/memory-replay.ts <eval dir> <start date> <output dir>` takes the home's `memory/` as of
  the start date from its git and walks the later messages in order, running capture (3 quiet minutes or 10 messages
  piled up, at least 10 minutes apart) and the tidy-up (nightly after 04:00 when idle, with named-file cleaning before
  09:00; a backlog of 30) where the server would, with the code it is run from and the same checks before applying.
  The output dir can go straight into `run`. What the conversation wrote into `memory/` itself is not replayed, so
  compare only two replays from the same start, never a replay with live memory; one run on each of two versions of
  the code compares a change.

Sources, `<memory-related>`, checking against the original words and the over-budget rule were replayed this way
before release (2026-12-16, opus, once before the change and twice after): both runs after the change answered more
of the changed facts, the dates and the put-together questions right than the run before; the difference in accuracy
is within the noise, topic files grew steadily more slowly, and no tidy-up was refused.

## When to compact

A long-term conversation does not wait for its summary (since 2026-12-25, `extensions/checkpoint-ahead.ts`). Writing one
takes a model one and a half to four minutes, and a message sent during a compaction waits for its end: between 15 and
25 December that happened in at least 18 of 52 compactions of two busy conversations. So past the size below the summary
is written in the background, from the conversation as it is then, and the conversation goes on. Once it is written and
no turn is at work (nor one resting on a question, which a compaction would end), the compaction puts it in the place of
what it was written from; what was said meanwhile stays word for word after it. The context is a turn or two longer for
that. A compaction that cannot wait (Pi's own near the window, a plain `/compact`) takes the one being written; one with
instructions, one after an overflow, or one in a conversation compacted since writes its own. Its last lines tell the
model to go by the messages after it where they differ.

If the background one fails, the compaction falls back to Pi's own summary as below, which the person does wait for. One
not written after five minutes (`CHECKPOINT_LIMIT_MS`, the log gets a `checkpoint-late`) is given up without that: its
provider hangs, and would for Pi's summary too. That one, and one cut off by the end of its process, is begun again
after the next turn past the size, or the next idle hour. Claude Code (`precomputeCompactionEnabled`), OpenCode and
Anthropic's session-memory cookbook also write theirs in the background.

By the current model's context window (`thresholds()`). Claude and Gemini have 1M, OpenAI's models about 272k:

| Case | Threshold | 1M window | 272k window |
|---|---|---|---|
| Compaction after a turn (long-term conversations and coding sessions) | 70% of the window, at most 400k | 400k | 190k |
| Reminder to write memory | 90% of the compaction point | 360k | 171k |
| Compaction after idling ≥ 1 hour (`/gooko-tidy`) | 50% of the window, at most 250k | 250k | 136k |
| Pi's own automatic compaction | the window minus 16,384 | about 984k | about 256k |

Why the compaction point is capped at 400k (lowered from 700k on 2026-12-02): every request carries the whole context.
Most of it is cache reads, cheap per token but still counted against the subscription's limits, and a long-term
conversation easily goes past 400k, so everything beyond is carried again with every request. A compaction sends the
history to the model once without the cache, but a long-term conversation runs many more turns after it, so it pays
for itself within a few turns; details the summary might lose are covered by the layers above. Claude Code changed the
default compaction point of 1M models from about 967K to 400K the same day, for the same reason. Routines still use
Pi's own threshold (their context stays small).

Coding sessions also compact after a turn at the same compaction point (since 2026-12-09, `compactAfterRuns`). Before,
sessions had only Pi's own threshold, long coding sessions went far past 400k, and sessions make up a large part of
all context. Replaying past requests, the 400k threshold clearly lowers sessions' context tokens (the cost of the
compaction itself counted; files read again after it not counted). Sessions use Pi's own coding summary (what was
done, which files were read and changed) and write nothing to `memory/`; they compact only between turns, never
interrupting a running one, and a turn that goes past the threshold midway is caught by Pi's own threshold. Compare
before and after a change with `scripts/usage-report.mjs` (`docs/prompt-audit.md`).

Idle tidy: every 10 minutes the server looks for long-term conversations idle for an hour with a context of at least
100k and sends `/gooko-tidy`, once per idle stretch; the bridge decides by the model's window whether it is big enough.

Long-term conversations use the one-hour prompt cache (`PI_CACHE_RETENTION=long`): coming back within an hour hits
it, and coming back later meets a context that has already been tidied small. Pi's compaction call serializes the
conversation into text and does not use the cache itself, so there is no need to compact before the cache expires.

Nor does an assistant otherwise know today's date: the first message of each day carries a hidden note on the
environment (date, weekday, time, time zone) together with the device information, appended at the end of the
conversation so the cache is not broken.

## Project memory

A project is the fourth kind of home. Lasting knowledge about a project is kept in
`~/.gooko/projects/<id>/memory/notes.md` (one `- YYYY-MM-DD …` per line, owned by the `user` of `project.json`,
committed with the git history of `~/.gooko/projects`), never in the code repository (keeping decision 5 of
`docs/architecture.md`).

- **What goes where**: the repository's `AGENTS.md` holds team conventions; `project.instructions` holds hard rules
  for every turn (15 lines at most); `~/.gooko/projects/<id>/skills/` holds procedures; the project's
  `memory/notes.md` holds only what the repository cannot tell and what goes wrong without it: pitfalls of this host,
  how outside services behave, and why something was decided. Personal preferences and facts across projects stay in
  the personal `memory/`; one thing lives in one place.
- **Writing**: only through the `note_project` tool (`src/projects/notes.ts`, `extensions/project-notes.ts`), one
  appended line at a time (at most 300 characters; the server adds the date, refuses several lines and anything
  shaped like a secret, deduplicates by `noteKey`, commits one at a time and records the conversation id that wrote
  it). The person's Gooko, assistants and the project's own `session` can write (a `session` is held to its own
  project by `scopeToOwnProject`); a background `run` cannot. Nothing is captured automatically from session
  transcripts.
- **Reading**: a `session` and a project-level `run` get only the path and line count of `notes.md` in their opening
  prompt (nothing when the file is empty); the content stays out of the system prompt, and the model `read`s it when
  needed. `get_project` returns the metadata `notes: { path, count, updatedAt }`. The weekly check-up routine also
  looks for clearly stale or duplicate lines in `notes.md` (read-only; it proposes).
