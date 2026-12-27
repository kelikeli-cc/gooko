// Why a command was not handed to the agent, in both languages: the client gets its own (`ClientContext.language`).
import { ClientError, type LocalText } from "./client-errors.ts";
import type { ServerMessage } from "./protocol.ts";
import type { ErrorCode } from "./shared/error-codes.ts";

/** A command's answer when it was not handed over. */
export const failedAck = (key: string, error: string, extra?: { readonly restarting?: true; readonly busy?: true }): ServerMessage => ({
  t: "ack",
  key,
  status: "failed",
  error,
  ...extra,
});

export const REFUSALS = {
  notSent: { en: "Not sent", zh: "未能发出" },
  noConversation: (id: string): LocalText => ({ en: `No conversation ${id}`, zh: `找不到这个对话（${id}）` }),
  unconfirmed: {
    en: "Couldn’t confirm it reached the assistant last time. Check the conversation and send it again if it isn’t there.",
    zh: "上次未能确认是否送达助手，请查看对话记录，如果没看到请重新发送",
  },
  restarting: { en: "Gooko is restarting. Try again in a moment.", zh: "Gooko 正在重启，请稍后再试" },
  preparing: {
    en: "This session is still setting up its worktree and dependencies. Send it once ready.",
    zh: "这个任务还在初始化 worktree 和依赖，就绪后再发",
  },
  setupFailed: (error: string): LocalText => ({ en: `This task’s setup failed: ${error}`, zh: `这个任务初始化失败：${error}` }),
  archiving: { en: "This task’s folder is being cleaned up. Try again in a moment.", zh: "正在清理这个任务的工作目录，请稍后再试" },
  finished: { en: "This task was finished meanwhile", zh: "这个任务已经完成" },
  stopped: { en: "Stopped. This message wasn’t sent.", zh: "已停止，这条消息未发出" },
  disabled: { en: "This member is disabled", zh: "该成员已停用" },
  answerSubmitting: { en: "Your answer is already being submitted.", zh: "回答正在提交中" },
  answerNotOpen: { en: "This question has already been answered or closed.", zh: "这个问题已经处理过了" },
  nextGone: { en: "This has already been answered.", zh: "这里已经回复过了" },
  startExited: (id: string): LocalText => ({ en: `The assistant exited while starting (${id})`, zh: `助手启动时意外退出了（${id}）` }),
  lostAgent: (detail: string): LocalText => ({
    en: `Gooko lost its connection to the assistant (${detail}). Check whether your last message went through.`,
    zh: `Gooko 与助手断开了连接（${detail}），请查看刚刚的操作是否已生效`,
  }),
} as const;

export const refusalError = (text: LocalText, code?: ErrorCode): ClientError => new ClientError(text.en, text.zh, code);

/** The server is about to restart and takes nothing new. */
export const restartingError = (): ClientError => refusalError(REFUSALS.restarting, "restarting");

/** No room for one more running Pi child: worth trying again once one stops. */
export class RoomFull extends ClientError {
  constructor(limit: number) {
    super(
      `${limit} conversations are already running. Wait for one to finish before starting another.`,
      `已有 ${limit} 个对话正在运行，请等其中一个结束后再开始新对话`,
      "rate_limited",
    );
  }
}
