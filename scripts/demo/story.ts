// What the demo shows: a made-up person, their projects, conversations, tasks and routines, in English and in Chinese
// from the same lines, so both README screenshots tell the same story. Nobody and nothing here is real.

export type DemoLanguage = "en" | "zh-CN";

/** One thing in a conversation. Lines follow each other a few seconds apart, unless one says how long ago it was. */
export type Line = { readonly minutesAgo?: number } & (
  | { readonly user: string }
  /** A reply, with the buttons and the to-do it ends on. */
  | { readonly reply: string; readonly todo?: string; readonly next?: readonly string[] }
  | { readonly tool: string; readonly args: Readonly<Record<string, unknown>>; readonly result: string; readonly seconds?: number }
  /** A session's result, as it reaches the conversation that asked for it. */
  | { readonly card: string }
  /** A routine's result. */
  | { readonly routine: string; readonly body: string }
);

export interface DemoTask {
  readonly needsText?: string;
  readonly doneMinutesAgo?: number;
  readonly doneNote?: string;
  readonly laterDays?: number;
  readonly laterNote?: string;
}

export interface DemoSession {
  readonly id: string;
  readonly title: string;
  /** A project's id; none for work outside a project. */
  readonly project?: string;
  readonly branch?: string;
  readonly createdMinutesAgo: number;
  readonly lines: readonly Line[];
  /** What its branch changed: the whole new text of each file. */
  readonly changes?: Readonly<Record<string, string>>;
  readonly commit?: string;
  readonly pr?: {
    readonly number: number;
    readonly state?: "MERGED";
    readonly checks: Readonly<Record<string, "pass" | "pending">>;
  };
  readonly task?: DemoTask;
  readonly unread?: boolean;
  readonly question?: {
    readonly header: string;
    readonly question: string;
    readonly context: string;
    readonly options: readonly { readonly label: string; readonly description: string; readonly recommended?: boolean }[];
  };
  /** Sent to the stand-in model once the server is up: this session is at work for as long as the demo runs. */
  readonly runs?: string;
}

export interface Story {
  readonly person: string;
  readonly about: string;
  readonly replyLanguage: string;
  readonly assistants: readonly {
    readonly name: string;
    readonly description: string;
    readonly avatar?: "starlight" | { readonly background: string };
    readonly color?: string;
    readonly unread?: boolean;
    readonly lines: readonly Line[];
  }[];
  readonly projects: readonly { readonly id: string; readonly title: string; readonly files: Readonly<Record<string, string>> }[];
  readonly main: readonly Line[];
  readonly sessions: readonly DemoSession[];
  readonly routines: readonly { readonly id: string; readonly name: string; readonly description: string; readonly cron: string }[];
  /** What the running session says before its first step, and while it works. */
  readonly working: { readonly plan: string; readonly found: string };
  /** The stand-in model's answer to anything typed into the demo. */
  readonly canned: string;
}

const EXPORT_BEFORE = `import { buildPdf } from "./pdf";
import type { Trip } from "./trip";

export async function exportTrip(trip: Trip) {
  const file = await buildPdf(trip);
  window.open(URL.createObjectURL(file));
}
`;

const EXPORT_AFTER = `import { buildPdf } from "./pdf";
import type { Trip } from "./trip";

export async function exportTrip(trip: Trip) {
  const file = await buildPdf(trip);
  // Safari blocks a window opened after an await, so the file is downloaded instead.
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = \`\${trip.name}.pdf\`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
`;

const SEARCH = `import type { Trip } from "./trip";

export function searchTrips(trips: Trip[], query: string) {
  const words = query.toLowerCase().split(/\\s+/).filter(Boolean);
  return [...trips]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .filter((trip) => words.every((word) => JSON.stringify(trip).toLowerCase().includes(word)));
}
`;

const OFFLINE = `import type { Trip } from "./trip";

const CACHE = "trips-v1";

/** Keeps a saved trip on the device: its notes and tickets, and the map once we know how much of it. */
export async function keepOffline(trip: Trip) {
  const cache = await caches.open(CACHE);
  await cache.addAll([\`/trips/\${trip.id}\`, ...trip.tickets.map((ticket) => ticket.url)]);
}

export async function openOffline(id: string) {
  const cache = await caches.open(CACHE);
  return (await cache.match(\`/trips/\${id}\`))?.json() as Promise<Trip | undefined>;
}
`;

/** Paths in `files` a line can point at: `{files}/kyoto-day-1.png` (seed.ts puts the folder in). */
export const FILES = "{files}";

export function story(language: DemoLanguage): Story {
  const l = (en: string, zh: string) => (language === "zh-CN" ? zh : en);
  const safari = l("Fix Safari export", "修复 Safari 导出");

  return {
    person: l("Alice", "小夏"),
    about: l(
      "# Alice\n\n- Makes Paperboat, a small trip planner. Works alone, ships on Fridays.\n- Likes short answers with the decision first.\n",
      "# 小夏\n\n- 独立开发旅行规划应用「纸船」，习惯周五发版。\n- 喜欢简短的回答，先说结论。\n",
    ),
    replyLanguage: l("English", "中文"),
    assistants: [
      {
        name: l("Nova", "星野"),
        description: l("Research: compares options, checks sources, writes it up", "调研：比较方案、核对来源、整理成文"),
        avatar: "starlight",
        unread: true,
        lines: [
          {
            minutesAgo: 190,
            user: l("Which map provider should we use for offline maps? Price matters more than looks.", "离线地图用哪家的服务合适？价格比好看更重要。"),
          },
          {
            tool: "write",
            args: { path: `${FILES}/${l("map-providers.csv", "地图服务对比.csv")}`, content: "" },
            result: l("Wrote map-providers.csv", "已写入 地图服务对比.csv"),
          },
          {
            reply: l(
              `**Go with self-hosted vector tiles.** At 5,000 people a month it is the only option whose price does not grow with every download.\n\n| Option | Offline | Cost at 5,000 people |\n|---|---|---|\n| Self-hosted tiles | Yes | about $20 a month |\n| Hosted, pay per tile | Yes, capped | about $140 a month |\n| Hosted, free tier | No | $0 |\n\nThe full comparison is in [map-providers.csv](${FILES}/map-providers.csv).`,
              `**建议自己托管矢量瓦片。** 按每月 5,000 人算，只有它的费用不会随下载量增长。\n\n| 方案 | 支持离线 | 5,000 人时的费用 |\n|---|---|---|\n| 自己托管 | 支持 | 每月约 140 元 |\n| 托管服务，按量计费 | 支持，有上限 | 每月约 1,000 元 |\n| 托管服务，免费档 | 不支持 | 0 元 |\n\n完整对比在 [地图服务对比.csv](${FILES}/地图服务对比.csv)。`,
            ),
          },
        ],
      },
      {
        name: l("Penny", "小账"),
        description: l("Home: bills, subscriptions, deliveries", "生活：账单、订阅、快递"),
        avatar: { background: "#10302F" },
        color: "teal",
        lines: [
          { minutesAgo: 1500, user: l("Anything renewing this month that I don’t use?", "这个月有没有要续费但我没在用的订阅？") },
          {
            reply: l(
              "Two: the stock photo plan ($29, renews on the 28th) and a second cloud backup ($6). You have not opened either in three months. Shall I write the cancellation emails?",
              "有两个：图库会员（198 元，28 号续费）和多出来的一份云备份（40 元）。你已经三个月没用过了。要我把取消的邮件写好吗？",
            ),
          },
        ],
      },
    ],
    projects: [
      {
        id: "paperboat",
        title: l("Paperboat", "纸船"),
        files: {
          "README.md": "# Paperboat\n\nPlan a trip together.\n",
          "package.json": '{\n  "name": "paperboat",\n  "private": true,\n  "scripts": { "test": "vitest run" }\n}\n',
          "src/export.ts": EXPORT_BEFORE,
          "src/search.ts": SEARCH,
          "src/trip.ts":
            "export interface Trip {\n  id: string;\n  name: string;\n  stops: string[];\n  tickets: { url: string }[];\n  updatedAt: number;\n}\n",
        },
      },
      {
        id: "website",
        title: l("Website", "官网"),
        files: { "README.md": "# Website\n", "pages/pricing.md": "# Pricing\n\nFree while in beta.\n" },
      },
    ],
    main: [
      // Earlier days: something for the chat's history to find.
      { minutesAgo: 12_960, user: l("What did people ask for most in the beta?", "内测里大家提得最多的是什么？") },
      {
        reply: l(
          "Offline maps, by a wide margin: 23 of 61 messages. Then sharing a trip without an account (11) and exporting to PDF (9).",
          "离线地图，遥遥领先：61 条反馈里有 23 条。其次是免注册分享行程（11 条）和导出 PDF（9 条）。",
        ),
      },
      { minutesAgo: 8_700, user: l("Draft a day in Kyoto for the demo trip, easy on the walking", "给演示行程排一天京都，别走太多路") },
      {
        reply: l(
          `Four stops, 5 km in all, with lunch at the market:\n\n![Kyoto, day 1](${FILES}/kyoto-day-1.png)\n\nThe text for each stop is in [kyoto-day-1.md](${FILES}/kyoto-day-1.md).`,
          `一共四站，全程 5 公里，午饭安排在市场：\n\n![京都第一天](${FILES}/kyoto-day-1.png)\n\n每一站的文字在 [京都第一天.md](${FILES}/京都第一天.md)。`,
        ),
      },
      { minutesAgo: 4_300, user: l("Move the 2.0 launch to the 16th", "2.0 发布改到 16 号") },
      {
        reply: l(
          "Moved to the 16th. The beta ends two days before, so there is time for one more fix. Checklist: https://github.com/acme/paperboat/issues/92",
          "已经改到 16 号。内测提前两天结束，还留得出一次修复的时间。清单在这里：https://github.com/acme/paperboat/issues/92",
        ),
      },
      {
        minutesAgo: 95,
        routine: l("Daily brief", "每日简报"),
        body: l(
          "**One thing needs you today:** how much map a trip keeps offline.\n\n- The trip card has two designs to choose from.\n- 14 new beta messages, 6 of them about export in Safari.\n- Nothing on the calendar.",
          "**今天有一件事等你决定：** 离线地图保存多大范围。\n\n- 行程卡片有两版设计可以选。\n- 新增 14 条内测反馈，其中 6 条说 Safari 里导不出来。\n- 今天没有其他安排。",
        ),
      },
      {
        minutesAgo: 62,
        user: l(
          "Fix the Safari export first. And give me a launch plan for 2.0, three weeks, keep it short.",
          "先修 Safari 导出。另外给我一份 2.0 的发布计划，三周，简短一点。",
        ),
      },
      {
        tool: "create_session",
        args: { project: "paperboat", title: safari, message: l("The export button does nothing in Safari.", "Safari 里点导出没有反应。") },
        result: '{"id":"fix-safari-export-3f9a1c"}',
      },
      {
        reply: l(
          "The Safari fix is under way in its own worktree. The plan:\n\n| Week | Goal | Done when |\n|---|---|---|\n| 1 | Finish offline maps | A saved trip opens in flight mode |\n| 2 | Beta with 50 people | No crash for three days |\n| 3 | Launch | Site, changelog and store page are live |\n\nI left shared editing out of 2.0. It needs accounts, and nobody in the beta asked for it.",
          "Safari 的问题已经在单独的 worktree 里开始修了。计划如下：\n\n| 周 | 目标 | 完成标准 |\n|---|---|---|\n| 1 | 做完离线地图 | 飞行模式下能打开已保存的行程 |\n| 2 | 50 人内测 | 连续三天没有崩溃 |\n| 3 | 发布 | 官网、更新日志和商店页面都已上线 |\n\n多人编辑没有放进 2.0：它需要账号体系，内测里也没有人提。",
        ),
      },
      { minutesAgo: 24, card: "fix-safari-export-3f9a1c" },
      {
        reply: l(
          "The export works in Safari again, and all checks on PR #128 pass. It is a small change; I would merge it before the beta build.",
          "Safari 里又能导出了，PR #128 的检查全部通过。改动很小，建议在打内测包之前合并。",
        ),
      },
      {
        minutesAgo: 9,
        user: l("Good. On Friday, go through the beta feedback and tell me what to fix first.", "好。周五帮我过一遍内测反馈，告诉我先修什么。"),
      },
      {
        tool: "save_schedule",
        args: {
          name: l("Beta feedback", "内测反馈"),
          kind: "cron",
          cron_expr: "0 10 * * 5",
          prompt: l("Read the new beta feedback and rank it.", "读新的内测反馈并排序。"),
        },
        result: '{"id":"beta-feedback"}',
      },
      {
        reply: l(
          "Set for Friday at 10:00. You will get the three fixes that help the most people, with the messages behind each.",
          "已经定在周五 10:00。到时给你影响人数最多的三个问题，并附上对应的反馈原文。",
        ),
      },
    ],
    sessions: [
      {
        id: "fix-safari-export-3f9a1c",
        title: safari,
        project: "paperboat",
        branch: "alice/fix-safari-export",
        createdMinutesAgo: 61,
        lines: [
          {
            minutesAgo: 61,
            user: l(
              "The export button does nothing in Safari. Find out why, fix it and open a pull request.",
              "Safari 里点导出没有反应。找出原因，修好并提 PR。",
            ),
          },
          { tool: "read", args: { path: "src/export.ts" }, result: EXPORT_BEFORE },
          { tool: "bash", args: { command: 'grep -rn "window.open" src' }, result: "src/export.ts:6:  window.open(URL.createObjectURL(file));" },
          { tool: "write", args: { path: "src/export.ts", content: EXPORT_AFTER }, result: "Wrote src/export.ts", seconds: 9 },
          { tool: "bash", args: { command: "pnpm test" }, result: "Test Files  6 passed (6)\n     Tests  41 passed (41)", seconds: 38 },
          {
            tool: "bash",
            args: { command: "git push -u origin alice/fix-safari-export && gh pr create --fill" },
            result: "https://github.com/acme/paperboat/pull/128",
            seconds: 7,
          },
          {
            minutesAgo: 25,
            reply: l(
              "The export works in Safari again: [PR #128](https://github.com/acme/paperboat/pull/128).\n\n**Cause.** The PDF is built first and the window opened after it. Safari only lets a page open a window right on the click, so it blocked this one without saying so.\n\n**Fix.** The file is now downloaded under the trip’s name:\n\n```ts\nlink.download = `${trip.name}.pdf`;\nlink.click();\n```\n\nAll 41 tests pass, one of them new. Chrome and Firefox behave as before.",
              "Safari 里又能导出了：[PR #128](https://github.com/acme/paperboat/pull/128)。\n\n**原因。** 代码先生成 PDF，再打开窗口。Safari 只允许在点击的当下打开窗口，所以悄悄拦掉了。\n\n**改法。** 现在直接下载文件，并用行程名命名：\n\n```ts\nlink.download = `${trip.name}.pdf`;\nlink.click();\n```\n\n41 个测试全部通过，其中一个是新加的。Chrome 和 Firefox 的表现不变。",
            ),
            todo: l("Review and merge PR #128", "审阅并合并 PR #128"),
            next: [l("Merge it", "合并"), l("Show me the diff", "看看改动")],
          },
        ],
        changes: {
          "src/export.ts": EXPORT_AFTER,
          "test/export.test.ts":
            'import { expect, test } from "vitest";\nimport { exportTrip } from "../src/export";\n\ntest("downloads the trip under its name", async () => {\n  const clicked = spyOnDownloads();\n  await exportTrip({ id: "1", name: "Kyoto", stops: [], updatedAt: 0 });\n  expect(clicked).toEqual(["Kyoto.pdf"]);\n});\n',
        },
        commit: "fix: download the export instead of opening a window",
        pr: { number: 128, checks: { "test / unit": "pass", "test / browsers": "pass", lint: "pass", build: "pass" } },
        task: { needsText: l("Review and merge PR #128", "审阅并合并 PR #128") },
      },
      {
        id: "offline-maps-7b20de",
        title: l("Offline maps", "离线地图"),
        project: "paperboat",
        branch: "alice/offline-maps",
        createdMinutesAgo: 170,
        lines: [
          { minutesAgo: 170, user: l("Make saved trips work without a connection, maps included.", "让保存的行程在没有网络时也能用，包括地图。") },
          { tool: "read", args: { path: "src/trip.ts" }, result: "export interface Trip { … }" },
          {
            minutesAgo: 118,
            reply: l(
              "Trips, notes and tickets now open offline. What is left is the map, and its size depends on how much of it a trip keeps.",
              "行程、笔记和票据现在离线也能打开。还差地图，大小取决于每个行程保存多大范围。",
            ),
          },
        ],
        changes: { "src/offline.ts": OFFLINE },
        commit: "feat: open saved trips offline",
        question: {
          header: l("Map area", "地图范围"),
          question: l("How much map should a trip keep offline?", "每个行程离线保存多大范围的地图？"),
          context: l("Sizes are for a five-day city trip.", "以五天的城市行程估算。"),
          options: [
            { label: l("Around each stop", "每个地点周边"), description: l("1 km around, about 40 MB", "周边 1 公里，约 40 MB"), recommended: true },
            { label: l("The whole city", "整座城市"), description: l("Nothing missing, about 300 MB", "不会缺，约 300 MB") },
            { label: l("Let people choose", "让用户自己选"), description: l("One more setting to explain", "多一个需要解释的设置") },
          ],
        },
      },
      {
        id: "faster-trip-search-c41e08",
        title: l("Faster trip search", "加快行程搜索"),
        project: "paperboat",
        branch: "alice/faster-trip-search",
        createdMinutesAgo: 6,
        lines: [],
        runs: l("Search takes a second with 500 trips. Make it feel instant.", "有 500 个行程时，搜索要等一秒。让它感觉不到等待。"),
      },
      {
        id: "trip-card-redesign-90ab3f",
        title: l("Redesign the trip card", "重新设计行程卡片"),
        project: "paperboat",
        branch: "alice/trip-card",
        createdMinutesAgo: 320,
        lines: [
          { minutesAgo: 320, user: l("The trip card feels flat. Show me two directions before you build one.", "行程卡片有点平。动手之前先给我看两个方向。") },
          { tool: "write", args: { path: "design/trip-card.html", content: "<article>…</article>" }, result: "Wrote design/trip-card.html", seconds: 21 },
          {
            minutesAgo: 41,
            reply: l(
              `Two directions, both drawn with the demo trip.\n\n**A. The place first.** A big picture, for people who browse their trips.\n\n![Trip card A](${FILES}/trip-card-a.png)\n\n**B. The plan first.** The next stops at a glance, for people on the road.\n\n![Trip card B](${FILES}/trip-card-b.png)\n\nI would build B: most openings in the beta happened during a trip.`,
              `两个方向，都用演示行程画的。\n\n**A：地点优先。** 大图，适合翻看行程的人。\n\n![行程卡片 A](${FILES}/trip-card-a.png)\n\n**B：安排优先。** 一眼看到接下来几站，适合已经在路上的人。\n\n![行程卡片 B](${FILES}/trip-card-b.png)\n\n我建议做 B：内测里大部分打开都发生在旅途中。`,
            ),
            next: [l("Build B", "做 B"), l("Mix the two", "两版结合")],
          },
        ],
        unread: true,
      },
      {
        id: "shared-trip-dark-mode-5d77e2",
        title: l("Dark mode for shared trips", "分享页深色模式"),
        project: "paperboat",
        branch: "alice/shared-dark-mode",
        createdMinutesAgo: 400,
        lines: [
          { minutesAgo: 400, user: l("Shared trips should follow the reader’s light or dark setting.", "分享出去的行程要跟随读者的深浅色设置。") },
          { minutesAgo: 14, reply: l("Done in PR #131. The browser checks are still running.", "已经在 PR #131 里完成，浏览器检查还在跑。") },
        ],
        changes: { "src/theme.ts": 'export const theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";\n' },
        commit: "feat: shared trips follow the reader's appearance",
        pr: { number: 131, checks: { "test / unit": "pass", lint: "pass", "test / browsers": "pending" } },
      },
      {
        id: "date-picker-e8f014",
        title: l("New date picker", "更换日期选择器"),
        project: "paperboat",
        branch: "alice/date-picker",
        createdMinutesAgo: 3_100,
        lines: [
          { minutesAgo: 3_100, user: l("Replace the date picker with one that handles time zones.", "把日期选择器换成支持时区的。") },
          { minutesAgo: 2_700, reply: l("Replaced and merged in PR #121.", "已经替换，并在 PR #121 合并。") },
        ],
        task: { doneMinutesAgo: 1_300, doneNote: l("PR #121 merged", "PR #121 已合并") },
      },
      {
        id: "changelog-2-0-b61c9d",
        title: l("Write the 2.0 changelog", "写 2.0 更新日志"),
        project: "website",
        createdMinutesAgo: 260,
        lines: [
          { minutesAgo: 260, user: l("Write the changelog for 2.0, for people who don’t read changelogs.", "写 2.0 的更新日志，给从来不看更新日志的人看。") },
          {
            minutesAgo: 52,
            reply: l(
              `The draft is one screen long: [changelog-2.0.md](${FILES}/changelog-2.0.md). It opens with offline maps and leaves the fixes for the end.`,
              `初稿只有一屏：[2.0-更新日志.md](${FILES}/2.0-更新日志.md)。开头讲离线地图，修复放在最后。`,
            ),
            todo: l("Read the changelog draft", "看一下更新日志初稿"),
          },
        ],
        task: { needsText: l("Read the changelog draft", "看一下更新日志初稿") },
      },
      {
        id: "pricing-page-14fa77",
        title: l("Refresh the pricing page", "更新价格页"),
        project: "website",
        createdMinutesAgo: 2_000,
        lines: [
          { minutesAgo: 2_000, user: l("Rework the pricing page for 2.0.", "为 2.0 重做价格页。") },
          { minutesAgo: 1_900, reply: l("The layout is ready. It only needs the new prices.", "版面已经做好，就差新价格。") },
        ],
        task: { laterDays: 4, laterNote: l("Waiting for the final prices", "等最终价格") },
      },
    ],
    routines: [
      {
        id: "morning-brief-demo",
        name: l("Daily brief", "每日简报"),
        description: l("What needs you today, every morning", "每天早上告诉你今天有什么要处理"),
        cron: "30 8 * * *",
      },
      {
        id: "beta-feedback",
        name: l("Beta feedback", "内测反馈"),
        description: l("Ranks the week’s beta messages", "给一周的内测反馈排序"),
        cron: "0 10 * * 5",
      },
      {
        id: "dependency-check",
        name: l("Dependency check", "依赖检查"),
        description: l("Updates worth taking, once a week", "每周看一次值得升级的依赖"),
        cron: "0 9 * * 1",
      },
    ],
    working: {
      plan: l("I’ll look at how search works today, then measure it.", "先看现在的搜索是怎么做的，再测一下时间。"),
      found: l(
        "Found it. Every keystroke sorts all 500 trips and turns each one into JSON before looking for the word. I’ll build the text to search once, when a trip changes, and keep the list sorted. ",
        "找到了。每敲一个字，都会把 500 个行程重新排序，再逐个转成 JSON 去找。我会在行程变化时把要搜索的文字准备好，并让列表一直保持有序。",
      ),
    },
    canned: l(
      "This is a demo with made-up data and no model behind it, so I can only say this.",
      "这是演示环境，数据是编的，也没有接模型，所以我只会说这一句。",
    ),
  };
}

/** The files the conversations point at, by name (the pictures are in scripts/demo/files). */
export function storyFiles(language: DemoLanguage): Readonly<Record<string, string>> {
  return language === "zh-CN"
    ? {
        "地图服务对比.csv":
          "方案,支持离线,每月 5000 人的费用,备注\n自己托管,是,约 140 元,需要一台小服务器\n托管服务（按量）,是（有上限）,约 1000 元,按瓦片计费\n托管服务（免费档）,否,0 元,不允许离线保存\n",
        "京都第一天.md": "# 京都第一天\n\n1. **伏见稻荷**，7:30，人还不多\n2. **锦市场**，12:00，午饭\n3. **鸭川**，15:00，散步\n4. **祇园**，18:00，晚饭\n",
        "2.0-更新日志.md":
          "# 纸船 2.0\n\n**没有信号也能用。** 保存过的行程，连地图一起，离线打开。\n\n**分享更简单。** 对方不需要注册。\n\n还修复了 Safari 导出等 31 个小问题。\n",
      }
    : {
        "map-providers.csv":
          "Option,Offline,Cost at 5000 people a month,Note\nSelf-hosted tiles,yes,about $20,needs one small server\nHosted (pay per tile),yes (capped),about $140,billed per tile\nHosted (free tier),no,$0,offline use not allowed\n",
        "kyoto-day-1.md":
          "# Kyoto, day 1\n\n1. **Fushimi Inari**, 7:30, before the crowds\n2. **Nishiki Market**, 12:00, lunch\n3. **Kamo River**, 15:00, a walk\n4. **Gion**, 18:00, dinner\n",
        "changelog-2.0.md":
          "# Paperboat 2.0\n\n**It works without a signal.** Saved trips open offline, maps included.\n\n**Sharing is simpler.** The other person needs no account.\n\nAlso fixed: export in Safari, and 31 smaller things.\n",
      };
}
