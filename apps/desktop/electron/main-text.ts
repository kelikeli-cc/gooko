// Words the main process shows (update, upload and install errors), in the language the window picked.
// The system language until the window says which one it shows.
let language: string = /^zh/i.test(Intl.DateTimeFormat().resolvedOptions().locale) ? "zh-CN" : "en";

const TEXT = {
  adHocSigned: {
    en: "This copy of Gooko uses an ad-hoc signature and can’t verify updates automatically. Install the DMG manually.",
    "zh-CN": "当前应用为临时签名，无法自动校验更新包，请改用 DMG 手动安装",
  },
  emptyUpdate: { en: "The update is empty", "zh-CN": "更新包为空" },
  badPath: { en: "The update contains an invalid path. Unpacking stopped.", "zh-CN": "更新包内含无效路径，已停止解压" },
  pathEscape: { en: "The update contains a file outside its folder. Unpacking stopped.", "zh-CN": "更新包内含超出目标目录的文件，已停止解压" },
  unexpectedEntry: (top: string) => ({ en: `The update contains an unexpected top-level file (${top})`, "zh-CN": `更新包内含意外的顶层文件（${top}）` }),
  badSize: { en: "The update’s size is wrong, so the download stopped", "zh-CN": "更新包体积异常，已停止下载" },
  downloadFailed: (status: number | string) => ({ en: `Download failed (HTTP ${status})`, "zh-CN": `下载失败（HTTP ${status}）` }),
  tooLarge: { en: "The download is larger than expected", "zh-CN": "下载文件超过预期大小" },
  noInPlace: {
    en: "This copy can’t use in-app updates from its current location, and the release has no DMG to download",
    "zh-CN": "当前运行位置不支持应用内更新，且该版本没有可下载的 DMG",
  },
  noDownload: { en: "This release has no file this app can download", "zh-CN": "该版本没有本应用可下载的文件" },
  shaMismatch: { en: "The update failed verification and was discarded", "zh-CN": "更新包校验失败，已自动丢弃" },
  noApp: { en: "The update has no valid Gooko.app", "zh-CN": "更新包缺少有效的 Gooko.app" },
  bundleIdMismatch: (id: string) => ({ en: `The update’s bundle ID doesn’t match (${id})`, "zh-CN": `更新包 Bundle ID 不匹配（${id}）` }),
  versionMismatch: (want: string, got: string) => ({
    en: `The update’s version doesn’t match (expected ${want}, got ${got})`,
    "zh-CN": `更新包版本信息不匹配（期望 ${want}，实际 ${got}）`,
  }),
  notConnected: { en: "Not connected to the server", "zh-CN": "未连接到服务端" },
  serverDidNotStop: { en: "The previous server didn’t stop within 190s", "zh-CN": "旧版服务端在 190 秒内未能停止" },
  serverDidNotStart: (seconds: number, log?: string) => ({
    en: `The server didn’t start within ${seconds}s${log ? `:\n${log}` : ""}`,
    "zh-CN": `服务端在 ${seconds} 秒内未能启动${log ? `：\n${log}` : ""}`,
  }),
  serverUpdating: { en: "The server is updating. Try again when it’s done.", "zh-CN": "服务端正在更新，完成后再试" },
  alreadyInstalling: { en: "Already installing", "zh-CN": "正在安装中" },
  noBundledServer: { en: "This build doesn’t include a server (only packaged releases do)", "zh-CN": "当前版本的 App 未内置服务端（仅正式打包版本包含）" },
  runsFromCheckout: {
    en: "This Mac runs Gooko from a source checkout (scripts/launchd.sh), so it was left unchanged",
    "zh-CN": "这台 Mac 正通过源码目录运行 Gooko（scripts/launchd.sh），已跳过修改",
  },
  removeCheckout: {
    en: "This Mac runs Gooko from a source checkout. Remove it with scripts/launchd.sh uninstall.",
    "zh-CN": "这台 Mac 正通过源码目录运行 Gooko，请运行 scripts/launchd.sh uninstall 移除",
  },
  checkTimeout: { en: "Checking for updates timed out", "zh-CN": "检查更新超时" },
  feedUnreachable: { en: "Couldn’t reach the update feed. Check the network and try again.", "zh-CN": "无法连接更新源，请检查网络后重试" },
  noFolders: { en: "Folders can’t be uploaded", "zh-CN": "不支持直接上传文件夹" },
  rendererCrashedMessage: { en: "The window keeps crashing", "zh-CN": "窗口反复崩溃" },
  rendererCrashedReload: { en: "Reload", "zh-CN": "重新加载" },
  rendererCrashedClose: { en: "Close window", "zh-CN": "关闭窗口" },
};

/** One message in every language it is written in. */
interface Words {
  readonly en: string;
  readonly "zh-CN": string;
}
export type TextKey = keyof typeof TEXT;
/** What a message is made from: nothing for a fixed one. */
type TextArgs<K extends TextKey> = (typeof TEXT)[K] extends (...args: infer A) => Words ? A : [];

/** The window's language tag; one these words are not written in shows them in English. */
export function setTextLanguage(value: unknown): string {
  if (typeof value === "string" && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(value)) language = value;
  return language;
}

function resolveLang(text: Words, lang: string | undefined): string {
  const byTag: Readonly<Record<string, string | undefined>> = { ...text };
  if (typeof lang === "string" && lang) {
    const exact = byTag[lang];
    if (exact !== undefined) return exact;
    const lower = lang.toLowerCase();
    const base = lower.split("-")[0];
    const hit = Object.keys(byTag).find((k) => k.toLowerCase() === lower) ?? Object.keys(byTag).find((k) => k.toLowerCase().split("-")[0] === base);
    if (hit) return byTag[hit] ?? text.en;
  }
  return text.en;
}

export function sayIn<K extends TextKey>(lang: string | undefined, key: K, ...args: TextArgs<K>): string {
  const entry: Words | ((...made: never[]) => Words) = TEXT[key];
  const text = typeof entry === "function" ? entry(...(args as never[])) : entry;
  return resolveLang(text, lang);
}

export function say<K extends TextKey>(key: K, ...args: TextArgs<K>): string {
  return sayIn(language, key, ...args);
}

/** The window's language, for requests whose answers carry text (`Accept-Language`). */
export const textLanguage = (): string => language;
