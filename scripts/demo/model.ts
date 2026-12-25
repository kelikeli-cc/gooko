// The model of the demo: a stand-in for Anthropic's Messages API on this computer, so the demo needs no sign-in and
// sends nothing anywhere. It plays one session at work (two real read-only steps, then a reply that never ends) and has
// one answer for everything else.
import { createServer, type ServerResponse } from "node:http";
import type { Story } from "./story.ts";

/** The header Pi sends with the conversation it runs (seed.ts, models.json). */
export const CONVERSATION_HEADER = "x-demo-conversation";

type Block = { readonly text: string } | { readonly tool: string; readonly input: Readonly<Record<string, unknown>> };

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function stream(res: ServerResponse, model: unknown, blocks: readonly Block[], open: boolean): Promise<void> {
  const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const usage = { input_tokens: 900, output_tokens: 1 };
  send("message_start", {
    message: { id: `msg_${Date.now()}`, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage },
  });
  for (const [index, block] of blocks.entries()) {
    if ("text" in block) {
      send("content_block_start", { index, content_block: { type: "text", text: "" } });
      for (const text of block.text.match(/.{1,4}/gsu) ?? []) {
        send("content_block_delta", { index, delta: { type: "text_delta", text } });
        await sleep(25);
      }
    } else {
      send("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_${Date.now()}_${index}`, name: block.tool, input: {} } });
      send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
    }
    // Still writing: the session stays at work until the demo is closed.
    if (open && index === blocks.length - 1) {
      const beat = setInterval(() => send("ping", {}), 10_000);
      res.once("close", () => clearInterval(beat));
      return;
    }
    send("content_block_stop", { index });
  }
  const stop_reason = blocks.some((block) => "tool" in block) ? "tool_use" : "end_turn";
  send("message_delta", { delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 40 } });
  send("message_stop", {});
  res.end();
}

/** Starts it on `port` and answers its address. `running`: the conversation that is to be seen at work. */
export async function startModel(story: Story, running: string | undefined, port: number): Promise<string> {
  let step = 0;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      if (req.method !== "POST" || !req.url?.startsWith("/v1/messages") || req.url.includes("count_tokens")) return void res.writeHead(404).end();
      const { model } = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { model?: unknown };
      const works = running !== undefined && req.headers[CONVERSATION_HEADER] === running;
      const turns: readonly (readonly Block[])[] = works
        ? [
            [
              { text: story.working.plan },
              { tool: "read", input: { path: "src/search.ts" } },
              { tool: "bash", input: { command: 'grep -rn "searchTrips" src' } },
            ],
            [{ text: story.working.found }],
          ]
        : [];
      const blocks = turns[step] ?? [
        {
          text: "导出失败的原因找到了：Safari 不会等图片解码完成，就把画布交给了 `toBlob`。\n\n已经改成先等所有图片解码，再开始绘制。三种浏览器都跑过一遍，结果一致。\n\n## 改了什么\n\n绘制前会先调用 `decode()`，全部完成后才继续。超过 5 秒还没解码完的图片会跳过，并在结果里标出来。\n\n- 导出按钮在等待时显示进度\n- 失败时说明是哪张图片\n- 重试只处理失败的那几张\n\n### 没有动的地方\n\n分享页的样式和接口都没有变，旧链接可以继续用。\n\n## 测试结果\n\n| 浏览器 | 之前 | 现在 |\n| --- | ---: | ---: |\n| Safari 18 | 42% | 100% |\n| Chrome 131 | 100% | 100% |\n| Firefox 133 | 97% | 100% |\n\n> 数据来自 200 次连续导出，图片大小在 1 到 8 MB 之间。\n\n## 接下来\n\n可以直接合并。上线后我会再看一天错误日志，确认没有新的失败。",
        },
      ];
      const open = works && step === turns.length - 1;
      if (works) step += 1;
      stream(res, model, blocks, open).catch(() => res.destroy());
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return `http://127.0.0.1:${port}`;
}
