// What the demo shows: a made-up person, their projects, conversations, tasks and routines, in English and in Chinese
// from the same lines, so both README screenshots tell the same story. Nobody and nothing here is real.

export type DemoLanguage = "en" | "zh-CN";

/**
 * One thing in a conversation. Lines follow each other a few seconds apart, unless one says how long ago it was. A
 * routine's stands at its last run before the next line that says so.
 */
export type Line = { readonly minutesAgo?: number } & (
  | { readonly user: string }
  /** A reply, with the buttons and the to-do it ends on. */
  | { readonly reply: string; readonly todo?: string; readonly next?: readonly string[] }
  | { readonly tool: string; readonly args: Readonly<Record<string, unknown>>; readonly result: string; readonly seconds?: number }
  /** A session's result, as it reaches the conversation that asked for it. */
  | { readonly card: string }
  /** What a routine (its id) wrote. The morning brief's is one line; the reply after it says the rest. */
  | { readonly routine: string; readonly says: string }
  /** What the partner's Gooko passes on. */
  | { readonly fromPartner: string }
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
  /** The other person on this Gooko, and what they call theirs. */
  readonly partner: { readonly name: string; readonly gooko: string; readonly device: string };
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
  /** What the morning brief thinks worth doing. */
  readonly suggestions: readonly {
    readonly title: string;
    readonly why: string;
    readonly noticed: string;
    readonly plan: string;
    readonly project?: string;
  }[];
  /** Beside the ones Gooko comes with; its morning brief is on. */
  readonly routines: readonly { readonly id: string; readonly name: string; readonly description: string; readonly cronExpr: string }[];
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

/** The routine Gooko comes with that the demo has turned on. */
export const MORNING_BRIEF = "morning-brief";

/** The demo's files (scripts/demo/files), as a line points at them: `{files}/kyoto-day-1.png` (seed.ts puts the folder in). */
export const FILES = "{files}";

export function story(language: DemoLanguage): Story {
  const l = (en: string, zh: string) => (language === "zh-CN" ? zh : en);
  const safari = l("Fix Safari export", "修复 Safari 导出");

  return {
    person: l("Alice", "小夏"),
    partner: { name: l("Ben", "阿川"), gooko: l("Biscuit", "团子"), device: l("Ben’s iPhone", "阿川的 iPhone") },
    about: l(
      "# Alice\n\n- Makes Paperboat, a small trip planner. Works alone, ships on Fridays.\n- Lives with Ben and their cat, Mochi.\n- Likes short answers with the decision first.\n",
      "# 小夏\n\n- 独立开发旅行规划应用「纸船」，习惯周五发版。\n- 和阿川一起住，养了一只猫，叫年糕。\n- 喜欢简短的回答，先说结论。\n",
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
            minutesAgo: 1_900,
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
          { minutesAgo: 190, user: l("Where does the 40 MB for a trip’s map come from?", "一个行程的地图 40 MB，这个数是怎么来的？") },
          {
            reply: l(
              String.raw`Each stop keeps a circle of map around it, so the size grows with the number of stops and with the square of the radius:

$$
S \approx n \cdot \pi r^2 \cdot d
$$

Here $n$ is the number of stops, $r$ the radius in km and $d$ the map data for one km². A five-day trip has about 20 stops, and I measured $d \approx 0.65$ MB:

$$
S \approx 20 \times 3.14 \times 1^2 \times 0.65 \approx 41\ \text{MB}
$$

| Radius | Size |
|---|---|
| 0.5 km | about 10 MB |
| **1 km** | **about 41 MB** |
| 2 km | about 163 MB |

> This counts every circle in full. Stops in a city center overlap, so most trips will be smaller.`,
              String.raw`每个地点保存周边一圈地图，所以大小和地点数成正比，和半径的平方成正比：

$$
S \approx n \cdot \pi r^2 \cdot d
$$

其中 $n$ 是地点数，$r$ 是半径（公里），$d$ 是每平方公里的地图数据量。五天的行程大约有 20 个地点，实测 $d \approx 0.65$ MB：

$$
S \approx 20 \times 3.14 \times 1^2 \times 0.65 \approx 41\ \text{MB}
$$

| 半径 | 大小 |
|---|---|
| 0.5 公里 | 约 10 MB |
| **1 公里** | **约 41 MB** |
| 2 公里 | 约 163 MB |

> 这里把每一圈都算满了。市中心的地点挨得近，圈会重叠，多数行程实际更小。`,
            ),
          },
        ],
      },
      {
        name: l("Penny", "小账"),
        description: l("Home: bills, renewals, what’s for dinner", "家里：账单、续费、晚饭吃什么"),
        avatar: { background: "#10302F" },
        color: "teal",
        lines: [
          { minutesAgo: 5_900, user: l("Anything renewing this month that I don’t use?", "这个月有没有要续费但我没在用的订阅？") },
          {
            reply: l(
              "Two: the stock photo plan ($29, renews on the 28th) and a second cloud backup ($6). You have not opened either in three months. Shall I write the cancellation emails?",
              "有两个：图库会员（198 元，28 号续费）和多出来的一份云备份（40 元）。你已经三个月没用过了。要我把取消的邮件写好吗？",
            ),
          },
          { minutesAgo: 1_750, user: l("The car insurance runs out tomorrow. Is it worth switching?", "车险明天到期，值得换一家吗？") },
          {
            reply: l(
              "**No, renew the one you have.** The cheapest offer saves $24 a year, but with a higher deductible and no roadside help.\n\n| | Your insurer | Offer A | Offer B |\n|---|---:|---:|---:|\n| A year | $612 | $588 | $655 |\n| Deductible | $300 | $500 | $300 |\n| Roadside help | Yes | No | Yes |\n\nRenew by midnight tomorrow; it takes five minutes in their app.",
              "**不用换，续现在这家。** 最便宜的一家一年只省 160 元，三者险保额低了，还没有道路救援。\n\n| | 现在这家 | 报价 A | 报价 B |\n|---|---:|---:|---:|\n| 一年 | 3,280 元 | 3,120 元 | 3,460 元 |\n| 三者险 | 300 万 | 200 万 | 300 万 |\n| 道路救援 | 有 | 没有 | 有 |\n\n明天 24 点前续就行，在他们的 App 里五分钟能办完。",
            ),
          },
          {
            minutesAgo: 145,
            user: l("Three dinners for this week? Use up what’s in the fridge. Ben is out on Thursday.", "这周排三顿晚饭，先把冰箱里的用掉。阿川周四不在家。"),
          },
          {
            reply: l(
              "The tofu and the broccoli go first:\n\n| Dinner | What | Time |\n|---|---|---|\n| Wednesday | Crispy tofu with broccoli and rice | 30 min |\n| Thursday, just you | Garlic noodles with a fried egg | 15 min |\n| Friday | Tomato and beef stew, bread | 20 min, then 1½ hours on its own |\n\n**To buy**\n\n- [ ] Stewing beef, 600 g\n- [ ] Tomatoes, 4\n- [ ] Scallions\n- [x] Tofu and broccoli, in the fridge",
              "先用掉豆腐和西兰花：\n\n| 晚饭 | 做什么 | 时间 |\n|---|---|---|\n| 周三 | 家常豆腐，清炒西兰花 | 30 分钟 |\n| 周四，你一个人 | 葱油拌面，加个煎蛋 | 15 分钟 |\n| 周五 | 番茄炖牛腩，米饭 | 动手 20 分钟，再炖一个半小时 |\n\n**要买**\n\n- [ ] 牛腩 600 克\n- [ ] 番茄 4 个\n- [ ] 小葱一把\n- [x] 豆腐和西兰花，冰箱里有",
            ),
            next: [l("Add it to Reminders", "加到提醒事项"), l("Swap one dish", "换一道菜")],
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
      { minutesAgo: 19_000, user: l("What did people ask for most in the beta?", "内测里大家提得最多的是什么？") },
      {
        reply: l(
          "Offline maps, by a wide margin: 23 of 61 messages. Then sharing a trip without an account (11) and exporting to PDF (9).",
          "离线地图，遥遥领先：61 条反馈里有 23 条。其次是免注册分享行程（11 条）和导出 PDF（9 条）。",
        ),
      },
      {
        minutesAgo: 18_990,
        user: l("Do that every Friday, and tell me what to fix first.", "以后每周五都帮我过一遍，告诉我先修什么。"),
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
          "Set for Fridays at 10 am. You will get the three fixes that help the most people, with the messages behind each.",
          "已经定在每周五 10:00。到时给你影响人数最多的三个问题，并附上反馈原文。",
        ),
      },
      {
        routine: "beta-feedback",
        says: l(
          "Three to fix first, out of 14 new messages:\n\n1. **Export does nothing in Safari**, 6 people\n   > “I tap Export and nothing happens. Chrome is fine.”\n2. **Search is slow with many trips**, 4 people\n   > “I have every trip since 2016 in here. Typing lags.”\n3. **Shared trips are bright at night**, 3 people\n   > “My partner opened the link in bed. Ouch.”\n\nThe other message says thanks.",
          "新增 14 条反馈，建议先修这三个：\n\n1. **Safari 里点导出没有反应**，6 人提到\n   > “点了导出什么都没发生，换 Chrome 就好了。”\n2. **行程多了搜索会卡**，4 人提到\n   > “我从 2016 年开始的行程都在里面，打字都跟不上。”\n3. **分享页晚上太亮**，3 人提到\n   > “对象躺床上点开链接，被晃醒了。”\n\n剩下一条是来道谢的。",
        ),
      },
      { minutesAgo: 4_900, user: l("Draft a day in Kyoto for the demo trip, easy on the walking", "给演示行程排一天京都，别走太多路") },
      {
        reply: l(
          `Four stops, 5 km in all, with lunch at the market:\n\n![Kyoto, day 1](${FILES}/kyoto-day-1.png)\n\nTimes, and what to do if it rains, are in [kyoto-day-1.md](${FILES}/kyoto-day-1.md).`,
          `一共四站，全程 5 公里，午饭安排在市场：\n\n![京都第一天](${FILES}/kyoto-day-1.png)\n\n每一站的时间和下雨的备选在 [京都第一天.md](${FILES}/京都第一天.md)。`,
        ),
      },
      { minutesAgo: 4_300, user: l("Push the 2.0 launch back a week", "2.0 发布往后推一周") },
      {
        reply: l(
          "Moved back a week. The beta still ends two days before, so there is time for one more fix. Checklist: https://github.com/acme/paperboat/issues/92",
          "已经推后一周。内测还是提前两天结束，留得出一次修复的时间。清单在这里：https://github.com/acme/paperboat/issues/92",
        ),
      },
      // At home: something to remember, and something for the two of them.
      {
        minutesAgo: 1_800,
        user: l("The vet says Mochi is allergic to chicken. Keep that in mind when I ask about treats.", "医生说年糕对鸡肉过敏，以后我问零食的时候记得避开。"),
      },
      {
        tool: "edit",
        args: {
          path: `${FILES}/memory/home.md`,
          edits: [
            {
              oldText: l("- Lives with Ben and Mochi, the cat.", "- 和阿川一起住，养了一只猫，叫年糕。"),
              newText: l(
                "- Lives with Ben and Mochi, the cat.\n- Mochi is allergic to chicken: check treats and food for it.",
                "- 和阿川一起住，养了一只猫，叫年糕。\n- 年糕对鸡肉过敏：买零食和猫粮前先看配料。",
              ),
            },
          ],
        },
        result: "Edited memory/home.md",
      },
      {
        reply: l(
          "Noted. The salmon sticks you usually buy are fine, but the tuna ones have chicken broth in them, so skip those.",
          "记住了。你常买的三文鱼条可以继续吃；金枪鱼那款配料里有鸡汤，先别买了。",
        ),
      },
      {
        minutesAgo: 1_620,
        user: l(
          "Tell Ben: lunch at my parents’ on Saturday. He picks up Grandma, I’ll bring the cake.",
          "跟阿川说一声，周六中午去我爸妈家吃饭。他去接奶奶，蛋糕我来带。",
        ),
      },
      {
        tool: "send_to_member",
        args: {
          member: l("Ben", "阿川"),
          message: l(
            "Lunch at Alice’s parents’ on Saturday at noon. Could you pick up Grandma? Alice brings the cake.",
            "周六中午去小夏爸妈家吃饭，请你接一下奶奶，蛋糕小夏带。",
          ),
        },
        result: '{"sent":true}',
      },
      {
        tool: "save_calendar_event",
        args: { title: l("Lunch at Mom and Dad’s", "去爸妈家吃饭"), calendar: l("Home", "家庭") },
        result: '{"ok":true,"done":true}',
      },
      {
        reply: l(
          "Ben’s Gooko has it, and it is in your Home calendar: Saturday at noon.\n\n- **Ben** picks up Grandma\n- **You** bring the cake; it isn’t ordered yet",
          "已经转告阿川的 Gooko，也加进了「家庭」日历：周六 12:00。\n\n- **阿川**：接奶奶\n- **你**：带蛋糕，还没订",
        ),
      },
      { routine: MORNING_BRIEF, says: l("A clear morning, the vet at six", "上午没有安排，傍晚六点打疫苗") },
      {
        reply: l(
          "**A clear morning, good for moving 2.0 along.** Mochi’s shots are at 6 pm, so leave by 5:40.\n\n**Waiting for you**\n\n1. **How much map a trip keeps offline.** I’d go with 1 km around each stop: about 40 MB, and enough to walk by.\n2. **Which trip card to build.** Two designs are ready. I lean towards B, because most people open the app on the road.\n\n**Due today**\n\n- Car insurance, by midnight. Penny compared three offers: renew the one you have.\n\n**Taken care of**\n\n- PR #121, the new date picker, is merged, and nothing has broken since.",
          "**上午没有安排，适合把 2.0 往前推。** 年糕傍晚 6 点打疫苗，5:40 前要出门。\n\n**等你决定**\n\n1. **离线地图保存多大范围。** 我倾向每个地点周边 1 公里：约 40 MB，走路够用。\n2. **行程卡片做哪一版。** 两版设计都画好了。大家多半在路上打开，我倾向 B。\n\n**今天到期**\n\n- 车险，24 点前续保。小账比过三家，续现在这家就好。\n\n**已经处理好**\n\n- PR #121 更换日期选择器已合并，到现在没出问题。",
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
          "The Safari fix is under way in its own worktree. The plan:\n\n| Week | Goal | Done when |\n|---|---|---|\n| 1 | Finish offline maps | A saved trip opens in airplane mode |\n| 2 | Beta with 50 people | No crash for three days |\n| 3 | Launch | Site, changelog and store page are live |\n\nI left shared editing out of 2.0. It needs accounts, and nobody in the beta asked for it.",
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
        minutesAgo: 14,
        fromPartner: l(
          "Ben takes Mochi to the vet tonight, so Alice can stay at her desk. Grandma can leave at 11:15 on Saturday. She asks for a cake that is not too sweet.",
          "今晚年糕的疫苗阿川带去，小夏不用赶。周六奶奶 11:15 能出门。她说蛋糕别太甜。",
        ),
      },
      {
        tool: "save_calendar_event",
        args: { id: "demo-vet", title: l("Mochi’s shots (Ben goes)", "年糕打疫苗（阿川去）") },
        result: '{"ok":true,"done":true}',
      },
      {
        reply: l(
          "Ben wrote back:\n\n- **He takes Mochi to the vet tonight.** You can stay at your desk; I changed your calendar.\n- **Grandma can leave at 11:15 on Saturday.** He picks her up.\n- **She’d like a cake that isn’t too sweet.** That one is yours.",
          "阿川回话了：\n\n- **今晚他带年糕去打疫苗**，你不用赶着收工，日历已经改好。\n- **周六奶奶 11:15 能出门**，他去接。\n- **蛋糕别太甜**，奶奶特意说的，这件归你。",
        ),
      },
      {
        minutesAgo: 9,
        user: l("Thank him for me. I’ll pick up the cake on Friday after work, remind me.", "替我谢谢他。蛋糕我周五下班去取，提醒我。"),
      },
      {
        tool: "send_to_member",
        args: {
          member: l("Ben", "阿川"),
          message: l("Alice says thank you for taking Mochi. She picks up the cake on Friday.", "小夏说谢谢你带年糕去。蛋糕她周五去取。"),
        },
        result: '{"sent":true}',
      },
      {
        tool: "save_reminder",
        args: { title: l("Pick up the cake, not too sweet", "取蛋糕，别太甜的"), list: l("Home", "家里") },
        result: '{"ok":true}',
      },
      {
        reply: l(
          "Ben knows. Your reminder is set for Friday at 6 pm, in the Home list you two share, so he sees it too.",
          "已经转告阿川。提醒定在周五 18:00，放在你们共用的「家里」清单，他也看得到。",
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
        createdMinutesAgo: 1_700,
        lines: [
          { minutesAgo: 1_700, user: l("Make saved trips work without a connection, maps included.", "让保存的行程在没有网络时也能用，包括地图。") },
          { tool: "read", args: { path: "src/trip.ts" }, result: "export interface Trip { … }" },
          {
            minutesAgo: 1_640,
            reply: l(
              "Trips, notes and tickets now open without a connection. This is what happens when someone opens a trip:\n\n```mermaid\nflowchart LR\n  A[Open a trip] --> B{Online?}\n  B -- Yes --> C[Load it] --> D[Refresh the copy]\n  B -- No --> E{Saved?}\n  E -- Yes --> F[Open the copy]\n  E -- No --> G[Say how to save]\n```\n\n- [x] Trips and notes\n- [x] Tickets\n- [ ] Maps\n\nThe size of the map depends on how much of it a trip keeps.",
              "行程、笔记和票据现在没有网络也能打开。打开一个行程时是这样走的：\n\n```mermaid\nflowchart LR\n  A[打开行程] --> B{有网络吗}\n  B -- 有 --> C[从服务器读取] --> D[更新本地副本]\n  B -- 没有 --> E{保存过吗}\n  E -- 是 --> F[打开本地副本]\n  E -- 否 --> G[提示怎么保存]\n```\n\n- [x] 行程和笔记\n- [x] 票据\n- [ ] 地图\n\n地图的大小取决于每个行程保存多大范围。",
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
        createdMinutesAgo: 1_950,
        lines: [
          {
            minutesAgo: 1_950,
            user: l("The trip card feels flat. Show me two directions before you build one.", "行程卡片有点平。动手之前先给我看两个方向。"),
          },
          { tool: "write", args: { path: "design/trip-card.html", content: "<article>…</article>" }, result: "Wrote design/trip-card.html", seconds: 21 },
          {
            minutesAgo: 1_590,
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
        task: { doneMinutesAgo: 2_600, doneNote: l("PR #121 merged", "PR #121 已合并") },
      },
      {
        id: "quiet-dryer-2f60ac",
        title: l("Find a quiet dryer", "挑一台安静的烘干机"),
        createdMinutesAgo: 3_600,
        lines: [
          {
            minutesAgo: 3_600,
            user: l(
              "Find a heat pump dryer that fits a 60 cm gap and won’t wake the cat. Three at most.",
              "找热泵烘干机，要放得进 60 厘米的位置，别把猫吵醒。最多给我三台。",
            ),
          },
          {
            minutesAgo: 3_560,
            reply: l(
              "**B is the one.** It is the quietest, and the lint filter cleans itself.\n\n| | Width | Noise | Load | Price |\n|---|---:|---:|---:|---:|\n| A | 59.5 cm | 65 dB | 8 kg | $699 |\n| **B** | 59.6 cm | 58 dB | 9 kg | $849 |\n| C | 59.8 cm | 62 dB | 9 kg | $899 |\n\nLeave 2 cm free on each side for air: measure the gap once more before you order.",
              "**选 B。** 它最安静，滤网还能自动清洁。\n\n| | 宽度 | 噪音 | 容量 | 价格 |\n|---|---:|---:|---:|---:|\n| A | 59.5 厘米 | 65 分贝 | 8 公斤 | 3,999 元 |\n| **B** | 59.6 厘米 | 58 分贝 | 9 公斤 | 4,899 元 |\n| C | 59.8 厘米 | 62 分贝 | 9 公斤 | 5,299 元 |\n\n下单前再量一次，确认两侧还留得出散热的缝。",
            ),
          },
        ],
        task: { doneMinutesAgo: 3_000, doneNote: l("Ordered B, arrives on Sunday", "已下单 B，周日送到") },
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
    suggestions: [
      {
        title: l("Take the six store screenshots for 2.0", "给 2.0 拍六张商店截图"),
        why: l("The store page goes live in week 3", "第三周商店页面就要上线"),
        noticed: l("The launch checklist has the store page, but nobody has started on its pictures.", "发布清单里有商店页面，但截图还没人动手。"),
        plan: l(
          "Use the Kyoto trip for all six. Take them once offline maps are in, light and dark.",
          "六张都用京都的演示行程。等离线地图做完再拍，深浅色各一套。",
        ),
        project: "website",
      },
      {
        title: l("Order the cake for Saturday", "订周六的蛋糕"),
        why: l("The bakery needs two days", "蛋糕店要提前两天订"),
        noticed: l("Saturday’s lunch is in the calendar and the cake is yours. It isn’t ordered yet.", "周六的午饭在日历里，蛋糕由你带，还没订。"),
        plan: l("Find two bakeries near work that make one for five people, then ask you which.", "在公司附近找两家能做五人份的，再问你选哪家。"),
      },
    ],
    routines: [
      {
        id: "beta-feedback",
        name: l("Beta feedback", "内测反馈"),
        description: l("Ranks the week’s beta messages", "给一周的内测反馈排序"),
        cronExpr: "0 10 * * 5",
      },
      {
        id: "dependency-check",
        name: l("Dependency check", "依赖检查"),
        description: l("Updates worth taking, once a week", "每周看一次值得升级的依赖"),
        cronExpr: "0 9 * * 1",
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
