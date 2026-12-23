// Words the main process shows (update, upload and install errors, the app menu), in the language the window picked.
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
  installingCuaDriver: {
    en: "Installing CuaDriver, which lets Gooko see the screen, click and type. A guide for two macOS permissions opens next.",
    "zh-CN": "正在安装 CuaDriver，Gooko 靠它看屏幕、点击和输入。装好后会弹出引导，带你打开两项系统权限。",
  },
  cuaDriverDone: { en: "All set. Close this window and go back to Gooko.", "zh-CN": "都好了，关掉这个窗口，回到 Gooko 就行" },
  cuaDriverFailed: {
    en: "Not finished yet. Go back to Gooko to see what is left; you can start the installation again there.",
    "zh-CN": "还没全部完成。回到 Gooko 看看还差哪一步，也可以在那里重新安装。",
  },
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
    en: "This computer runs Gooko from a source checkout (scripts/launchd.sh), so it was left unchanged",
    "zh-CN": "这台电脑正通过源码目录运行 Gooko（scripts/launchd.sh），已跳过修改",
  },
  removeCheckout: {
    en: "This computer runs Gooko from a source checkout. Remove it with scripts/launchd.sh uninstall.",
    "zh-CN": "这台电脑正通过源码目录运行 Gooko，请运行 scripts/launchd.sh uninstall 移除",
  },
  checkTimeout: { en: "Checking for updates timed out", "zh-CN": "检查更新超时" },
  feedUnreachable: { en: "Couldn’t reach the update feed. Check the network and try again.", "zh-CN": "无法连接更新源，请检查网络后重试" },
  noFolders: { en: "Folders can’t be uploaded", "zh-CN": "不支持直接上传文件夹" },
  rendererCrashedMessage: { en: "The window keeps crashing", "zh-CN": "窗口反复崩溃" },
  rendererCrashedReload: { en: "Reload", "zh-CN": "重新加载" },
  rendererCrashedClose: { en: "Close window", "zh-CN": "关闭窗口" },
  // The application menu (menu.ts).
  menuAbout: (app: string) => ({ en: `About ${app}`, "zh-CN": `关于 ${app}` }),
  menuSettings: { en: "Settings…", "zh-CN": "设置…" },
  menuCheckForUpdates: { en: "Check for Updates…", "zh-CN": "检查更新…" },
  menuServices: { en: "Services", "zh-CN": "服务" },
  menuHide: (app: string) => ({ en: `Hide ${app}`, "zh-CN": `隐藏 ${app}` }),
  menuHideOthers: { en: "Hide Others", "zh-CN": "隐藏其他" },
  menuShowAll: { en: "Show All", "zh-CN": "全部显示" },
  menuQuit: (app: string) => ({ en: `Quit ${app}`, "zh-CN": `退出 ${app}` }),
  menuFile: { en: "File", "zh-CN": "文件" },
  menuCloseWindow: { en: "Close Window", "zh-CN": "关闭窗口" },
  menuEdit: { en: "Edit", "zh-CN": "编辑" },
  menuUndo: { en: "Undo", "zh-CN": "撤销" },
  menuRedo: { en: "Redo", "zh-CN": "重做" },
  menuCut: { en: "Cut", "zh-CN": "剪切" },
  menuCopy: { en: "Copy", "zh-CN": "拷贝" },
  menuPaste: { en: "Paste", "zh-CN": "粘贴" },
  menuPasteAndMatchStyle: { en: "Paste and Match Style", "zh-CN": "粘贴并匹配样式" },
  menuDelete: { en: "Delete", "zh-CN": "删除" },
  menuSelectAll: { en: "Select All", "zh-CN": "全选" },
  menuView: { en: "View", "zh-CN": "显示" },
  menuReload: { en: "Reload", "zh-CN": "重新加载" },
  menuForceReload: { en: "Force Reload", "zh-CN": "强制重新加载" },
  menuDevTools: { en: "Toggle Developer Tools", "zh-CN": "开发者工具" },
  menuActualSize: { en: "Actual Size", "zh-CN": "实际大小" },
  menuZoomIn: { en: "Zoom In", "zh-CN": "放大" },
  menuZoomOut: { en: "Zoom Out", "zh-CN": "缩小" },
  menuFullScreen: { en: "Toggle Full Screen", "zh-CN": "切换全屏" },
  menuWindow: { en: "Window", "zh-CN": "窗口" },
  menuMinimize: { en: "Minimize", "zh-CN": "最小化" },
  menuZoom: { en: "Zoom", "zh-CN": "缩放" },
  menuFront: { en: "Bring All to Front", "zh-CN": "前置全部窗口" },
  menuHelp: { en: "Help", "zh-CN": "帮助" },
  menuRepository: (app: string) => ({ en: `${app} on GitHub`, "zh-CN": `${app} 的 GitHub 仓库` }),
  menuReportIssue: { en: "Report an Issue…", "zh-CN": "报告问题…" },
};

/** One message in every language it is written in. */
interface Words {
  readonly en: string;
  readonly "zh-CN": string;
}
export type TextKey = keyof typeof TEXT;
/** What a message is made from: nothing for a fixed one. */
export type TextArgs<K extends TextKey> = (typeof TEXT)[K] extends (...args: infer A) => Words ? A : [];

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
