// The routines Gooko comes with: given once to the owner, off until they turn them on, named in their language (the
// prompts are for the model). A new one here reaches an existing database at its next start (RoutineScheduler.start).
import { type ClientLanguage, type LocalText, pick } from "../client-errors.ts";
import type { ScheduleInfo } from "../protocol.ts";
import type { ScheduleInput } from "./scheduler.ts";

export const BUILTIN_SCHEDULES: readonly (Omit<ScheduleInput, "enabled" | "userId" | "name" | "description"> & {
  readonly id: string;
  readonly builtin: string;
  readonly name: LocalText;
  readonly description: LocalText;
  /**
   * SHA-256 of the prompts this built-in came with before: a copy whose prompt is still one of them (its owner never
   * changed it) gets the prompt of now at the next start; one they edited is left as they wrote it.
   */
  readonly supersedes?: readonly string[];
  /** The same for its description, with the language each was in: an unchanged copy gets the new words in that language. */
  readonly supersededDescriptions?: Readonly<Record<string, "en" | "zh">>;
})[] = [
  {
    id: "weekday-pr-review",
    builtin: "weekday-pr-review",
    name: { en: "Weekday PR review", zh: "工作日 PR 预审" },
    description: {
      en: "On weekday mornings, checks open PRs with new commits in the last 24 hours in registered repositories; notifies only on high-risk problems",
      zh: "工作日早上检查已登记仓库过去 24 小时有新提交的进行中的 PR，只在发现高风险问题时通知",
    },
    kind: "cron",
    cronExpr: "0 10 * * 1-5",
    supersedes: [
      "1a02d972807b3e47bf2d65041dd28137b0b4f851f677e8d1ea6ec59a67c0246e",
      "5ce331eaba3eee0b4df2562c14beaa9b87e6ebdff23cf0a338884365af069034",
      "eda5167efe3b8e20f9134baa16c2d6e28bc9d6fdee494ab908a3a31089b6a799",
      "97d236543605d44d814a273c4b7b654418b8cd644c990e0f5e6ee3dcbc8367e8",
    ],
    supersededDescriptions: {
      "0a929ffe22a28552eeaffd8e1bb5511eea6e4262c7679a265ca202b341e52edb": "zh",
    },
    prompt: [
      "Check the open PRs in the Git repositories registered with Gooko (focus on PRs with new commits or failed CI in the last 24 hours; on Mondays, cover the whole weekend).",
      "Rules:",
      "- Call `list_tasks` with `suggestions` first so you skip PRs already being fixed by an active task unless a newer commit or failure appeared since.",
      "- Check read-only with `gh pr list` / `gh pr view` / `gh pr diff`; never comment on, approve, merge or push to a PR.",
      "- Look only for correctness, security, data loss, breaking changes or important CI failures; list the evidence by severity (PR number, file path, failing case).",
      "- If something needs attention, call `notify_owner` once with a short summary (attach `suggestion` with the PR link and latest update time when a fix or investigation is worth handing to a session); if there is no real risk, end quietly without calling `notify_owner`.",
    ].join("\n"),
  },
  {
    id: "weekly-profile-project-audit",
    builtin: "weekly-profile-project-audit",
    name: { en: "Weekly profile and project check-up", zh: "每周画像与项目体检" },
    description: {
      en: "Every Monday, checks USER.md, memory/ and project settings for stale or worth-keeping items and proposes changes",
      zh: "每周一检查 USER.md、memory/ 和项目配置是否有过期或可沉淀项，有建议时提出方案",
    },
    kind: "cron",
    cronExpr: "0 10 * * 1",
    supersedes: [
      "f28d2259fa88e5cb7eb28f6a89b8e8004d36ef4656ede73ea04f62d7e30fefda",
      "c073e2acf253b7707889bb11733104d9d4897048d1b9fe09516f6f7bcf520755",
      "45336b43ce7a476e413161abc2b07a19fca3c3de0453d61820732099698a7447",
      "6976b8f48063486451edb4d2a679ca34b4061ebbea328d3188b3bf0e38c44fc1",
      "64fb3b51555261dfb1cfb96b9139659046c91efa1bc6b90ccfae69125e62c2a7",
      "050bd0f496ce84ee0935bd06888dd38c5bb89708dd39f108adc517eac5d9ddee",
    ],
    prompt: [
      "Do one read-only check-up following `profile-curator` and `project-curator`:",
      "- Check whether `<person>` (USER.md) is over 60 lines or holds details of a single project.",
      "- Look through the `memory/` index and recent files for entries that are clearly stale, duplicated or contradict each other.",
      "- Spot-check registered projects with `get_project` for clearly stale settings; when `notes.count > 0`, read `notes.path` for clearly stale or duplicate lines.",
      "- Only propose short changes and call `notify_owner` to confirm; do not change any file. If all is well, end quietly.",
    ].join("\n"),
  },
  {
    id: "morning-brief",
    builtin: "morning-brief",
    name: { en: "Morning brief", zh: "早报" },
    description: {
      en: "Each morning, sets up your day across life and work: the shape of the day, upcoming plans or reminders, what is due, and who is waiting on you. Silent when there is nothing.",
      zh: "每天早上帮你理清今天的生活与工作：今日节奏、快到的个人安排与提醒、到期事项以及在等你的人。没有就不发。",
    },
    kind: "cron",
    cronExpr: "30 9 * * *",
    notifyLimit: 1,
    supersedes: [
      "f08640b56b1374a4c37cf35783cd3a0980dcdcc591c2ee664e2eabe905fed483",
      "46316e479a5008d6a023773dea4ee1346c7b7a2e85f9c0c56b3f73568520fa43",
      "c5f48cf7c451be528055b5b43e138a6b76a38eeeb7a83b2e5ba1ce4a8d504509",
      "f8c9369dc0a305bab48acea0f9d271a708f1c5663baf40ae4c43fbca872889eb",
      "ea97c158bc1d5e8bfd26bfb0e6a43583ee71ad6e1327e00eb64e8e9ed34739c4",
      "150dfabe2e531f2a35705373858dc74d44f618f35fa4aaa3bba761fbab5e61a3",
      "b2570212d3c4390b7ede049a980afde518a21968264d9652770b9b518fe6228d",
      "3f2691f4cc0c5678ac13249132976a058ae9726c4d48b68d4b9d5d4adf7673f7",
    ],
    supersededDescriptions: {
      f884d123e8c07ed9e61fc158b3c453d622b18c681b372e198aa18071cfb489a2: "en",
      f2d4f488ce8ae3345dd382a7fe7124a055cf5a58673b27a9792943326184c14f: "zh",
      de24eba8a4d8dfaaad8983ff9f42cd0f50991bbc36c014265bd03a2325070acb: "en",
      "484815c0f80337df9c4418a5d62f4a3de873ea14c3149ce0ce720828effa3bcf": "zh",
      b8f1f94314e3c4886a93120c0af482601fe31569f84ef7df3b8e73b06806dcb8: "en",
      "5edb25a2733a1603d6b15068fce2c6408213bb193698bae0e15e9d6fc36dc583": "zh",
    },
    prompt: [
      "Put together this morning's brief for your person—life and work together: what matters today.",
      "- Scan fresh first across what touches their day: connected apps (search your tools for chat, mail, calendar, reminders/notes and issue tracker; read calls only), `<gooko-memory>` for dated personal plans, reminders, trips, appointments, renewals, promises or goals coming up soon (and `<person>` for what they care about or asked to include/skip, such as quieter weekends), `gh` for review requests and failing checks on open PRs when signed in, and `list_tasks` with `suggestions` for open tasks and waiting suggestions. Look also at recent sent messages for promises still open and the next few days' non-routine events (appointments, trips, personal plans, meetings) for prep hidden in earlier threads.",
      "- After the fresh scan (so yesterday does not anchor today), read `$GOOKO_HELD_NOTES` and `$GOOKO_ROUTINE_DIR/open-items.md` if present, and recheck any lead you missed at its source.",
      "- Before including, suggesting or taking back an item, open its thread or PR and check recent sent messages to confirm whether your person already replied or someone settled it elsewhere. If a source failed or was cut off before you could check, note the uncertainty and never take a suggestion back or say the day is clear.",
      "- When `gh` is signed in, look at your person's own open PRs (`gh search prs --author=@me --state=open`), whether or not a session works on them: for each one nothing moved on for two working days, find what it waits for (whose review, a failing check, a conflict, their own merge) and say that in the item. One a session of theirs follows is being looked after: name it only when it waits on a person.",
      "- Tasks finished by themselves since yesterday (`done_by` server) are no reason to write; in a brief you send anyway, name them together in one last line.",
      "- Take back (`dismiss_suggestion`) each routine-made waiting suggestion you confirmed no longer holds.",
      '- Group related threads across apps by the goal or plan they serve, treating personal life and work on equal footing. Keep what truly matters today: upcoming personal plans, appointments, trips, renewals or dated promises; main priorities where acting today changes the outcome (personal projects, learning, home/family, or work); someone waiting on their reply or decision; something due today or overdue; or a task waiting on them / unstuck / stale. Rank by real impact and what waiting costs—not by an outsider\'s "urgent" or repeated chase, and do not let routine work noise crowd out personal plans or goals.',
      "- Where an item comes with work you could do for them, suggest it with `suggest_task` instead of writing a next step into the brief (for an unexpected payment or billing-change notice, ask them to check their own account directly instead of suggesting a task).",
      "- Update `$GOOKO_ROUTINE_DIR/open-items.md` with only still-open leads (goal/plan, date, who is waiting, source id; for sensitive personal items—health, money, legal, family—store only date and source id, and never store secrets). Never send, comment, write or change anything else.",
      "- If there is something, call `notify_owner` once with `wake: true` so the conversation delivers the brief to your person directly (keep `title` short and do not repeat the routine name in it): when you know today's schedule or plans, open with one short, warm line on the shape of the day (pace, clashes, early start, or something good to look forward to); then up to 6 short lines, most important first, saying clearly what is coming up, stuck or due, your lean and why when a decision is needed, and each item's own link or id from the tool when there is one.",
      "- If nothing needs them and no personal plan or reminder is coming up (and no connected source failed), end quietly without calling `notify_owner`.",
    ].join("\n"),
  },
  {
    id: "daytime-check",
    builtin: "daytime-check",
    name: { en: "Daytime check", zh: "白天检查" },
    description: {
      en: "Three times a day, looks through your connected apps for anything waiting on you and puts it among your suggestions. Notifies only for what cannot wait, at most twice a day.",
      zh: "每天三次查看已连接的应用里有没有等你处理的事，放进建议里；等不得的才通知，每天最多两条",
    },
    kind: "cron",
    cronExpr: "10 11,15,19 * * *",
    notifyLimit: 2,
    supersedes: [
      "a4276ae0e1f15f7d7479ac6fd02f81ec13c34d62365afae894f9bc5e8ef0f754",
      "cf376344fd40b22477391c3b30f8946d2cb64c29b34823f9f24ac7ce1ca7271a",
      "855f92cb7104bd7e4ced05c819bfb9cecd87e6a88e4d01ab967ac64ce5aa1922",
      "bd4fcbdd42817671c4cfda2b3eded8844904a03085013ef5df91857aea546241",
      "b4fe3f6f6cabed8b6a417f6febb99cbd180dafa655315801b39952e815b9dd42",
    ],
    supersededDescriptions: {
      e3bb6b4913b5f9470b2d7142458628a6d4a78d8b6ce8bdb49db9d9decd5ad0eb: "en",
      "1e8d11249ab820d79174c103c84440f1632953adfa7c6a479d7c67f22b74fbcc": "zh",
      "841b28bab6a3ff39da71d63f0fe3a74b26364ffde33b3fb4a6767c65a8c80acf": "en",
    },
    prompt: [
      "Look for anything—in life or work—that came up and is waiting on your person right now.",
      "- Look across their connected apps (search your tools for chat, mail, calendar, reminders/notes and issue tracker; read calls only), `gh` for review requests and failing checks on open PRs when signed in, and `list_tasks` with `suggestions` for what already is a task and what you suggested before.",
      "- Open threads and check recent sent messages across channels before suggesting or taking back: skip what your person already answered or settled elsewhere, and take back (`dismiss_suggestion`) waiting suggestions of yours only when confirmed no longer open (never when a source failed or was cut off).",
      "- For each thing that waits on them, call `suggest_task`, with its source and when that last changed (for an unexpected payment or billing-change notice, skip `suggest_task` and tell them to verify in their own account if urgent). The answer says whether they already have it: one that was already waiting, already is a task or was turned down they have seen, so leave it there.",
      '- Of the ones newly suggested (or newly escalated since they were suggested), notify only for what should not wait for tomorrow morning: someone they owe has been waiting for their reply, something of theirs broke or was escalated, or a deadline today (an outsider\'s "urgent" or repeated chase does not count on its own). Call `notify_owner` once with those (with a brief lean when a decision is needed); otherwise end quietly without calling `notify_owner`.',
      "- Never send, comment, write or change anything else.",
    ].join("\n"),
  },
];

/** Dynamically localizes an unmodified built-in schedule's name & description for the viewing client's language. */
export function localizeBuiltinSchedule(schedule: ScheduleInfo, language?: ClientLanguage): ScheduleInfo {
  if (!schedule.builtin || !language) return schedule;
  const tpl = BUILTIN_SCHEDULES.find((item) => item.id === schedule.id);
  if (!tpl) return schedule;
  const nameUnmodified = schedule.name === tpl.name.en || schedule.name === tpl.name.zh;
  const descUnmodified = schedule.description === tpl.description.en || schedule.description === tpl.description.zh;
  if (!nameUnmodified && !descUnmodified) return schedule;
  return {
    ...schedule,
    ...(nameUnmodified ? { name: pick(tpl.name, language) } : {}),
    ...(descUnmodified ? { description: pick(tpl.description, language) } : {}),
  };
}
