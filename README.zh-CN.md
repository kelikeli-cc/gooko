<div align="center">

<img src=".github/readme/logo.png" alt="" width="96">

# Gooko

**住在你自己电脑上的 AI 助手，你不在的时候也在干活。**

[下载](https://github.com/yikZero/gooko/releases/latest) · [安装说明](docs/install.md) · [安全](SECURITY.md) · [English](README.md) · 简体中文

</div>

<!-- Waiting for its picture, see .github/readme/README.md
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/readme/zh-CN/chat-dark.png">
    <img src=".github/readme/zh-CN/chat-light.png" alt="Mac 上的 Gooko：左边是助手和任务，右边的对话里有修好的 bug，也有家人捎来的话" width="960">
  </picture>
</p>
-->

Gooko 把私人助手和编程智能体放在一台常开的电脑上，你在一个地方和它们对话。它们有记忆，会在后台做事，需要你的时候再来找你。Gooko 基于 [Pi](https://github.com/earendil-works/pi)，用的是你已有的模型服务。

## 能做什么

### 记得住事的助手

一段一直聊下去的对话，不用每次重新开始。Gooko 的性格可以自己改，重要的事会记下来，夜里自动整理。你还可以为生活的其他方面添加更多助手，每个都有自己的记忆。

### 从一句话到一个 PR

把 bug 或者想法交给它，它会在单独的 Git worktree 里动手。你可以看改动、回答它的问题，再让它跟进 PR：检查没过、有人提了意见，它都会接着处理，直到合并。PR 功能目前支持 GitHub。

<!-- Waiting for its picture, see .github/readme/README.md
<p align="center">
  <img src=".github/readme/zh-CN/session.png" alt="一次编程任务：左边说明原因和改法，右边是检查全部通过的 PR" width="800">
</p>
-->

### 要你处理的，都在一处

等你回答的问题、等你合并的 PR、等你看的草稿，都在同一个列表里。正在进行的不会打扰你，暂时不想管的可以放到指定的那天再说。

<!-- Waiting for its picture, see .github/readme/README.md
<p align="center">
  <img src=".github/readme/zh-CN/tasks.png" alt="任务列表：三件事等你回答或审阅，一条新回复，两条建议，一个任务正在进行" width="800">
</p>
-->

### 还有这些

- **定时任务。** “每天早上”“每周五十点”，用平常的话说就行。它在后台运行，做完向你汇报。
- **聊过的都找得到。** 每段对话里的消息、图片、文件和链接，都可以按关键词或日期查找。
- **文件就地打开。** 图片、视频、Markdown、表格和代码直接在对话里预览。选中任意一段就能引用回复。
- **换台设备接着用。** 在自己的网络里，用另一台 Mac 也能连上。几个人可以共用一台主机，助手和数据各归各的。
- **操作电脑和浏览器。** 在你允许之后，它可以操作主机上的应用和网页。
- **在 iPhone 上。** 从系统分享菜单发给任意助手，在通知里直接回复，用接力继续 Mac 上的对话。iOS 应用还没有上架，需要[自己构建](apps/ios/README.md)。

<!-- Waiting for its picture, see .github/readme/README.md
<p align="center">
  <img src=".github/readme/zh-CN/ios-chat.png" alt="在 iPhone 上和 Gooko 对话" width="280">
  &nbsp;&nbsp;
  <img src=".github/readme/zh-CN/ios-tasks.png" alt="iPhone 上的任务列表" width="280">
</p>
-->

## 安装

**在 Mac 上**，需要 Apple 芯片和 macOS 15 或更高版本：

1. 从 [Releases](https://github.com/yikZero/gooko/releases/latest) 下载 `Gooko.dmg`，把 Gooko 拖进“应用程序”。
2. 打开后点**开始使用**，再点**安装**，服务会作为后台程序装在这台 Mac 上。
3. 登录一家模型服务：Anthropic、OpenAI、Google，或者 Pi 支持的其他服务。

应用会自动更新。

**在常开的 Linux 机器上**，可以只装服务，再用 Mac 连接它：

```bash
curl -fsSL https://github.com/yikZero/gooko/releases/latest/download/install-server.sh | sh
```

后面的步骤见 [docs/server.md](docs/server.md)。有些功能要用到 Git、GitHub CLI 等工具，见[工具清单](docs/install.md#tools-some-features-need)。

登录方式和 Pi 一样：在浏览器里登录账号、填 API key，或者沿用电脑上已经配置好的 Pi。订阅能不能在 Gooko 这类第三方应用里使用，由各家服务的条款决定，请先确认你的账号是否允许。

## 使用前请先了解

Gooko 里的智能体对运行它的系统账号有**完全访问权限**，包括文件、命令和已登录的服务，和在终端里运行编程智能体一样，没有沙盒。对话和记忆保存在你自己的电脑上，每次请求需要的内容会发给你选择的模型服务。请先读 [SECURITY.md](SECURITY.md)。

Gooko 还在早期开发阶段，变化会比较频繁。

## 它是怎么工作的

**服务**运行在那台常开的电脑上，保存对话、记忆和项目，每段对话都有一个自己的 Pi 智能体。Mac 和 iPhone 上的**应用**只是看它的窗口，关掉应用，工作不会停。应用在你自己的网络里连接服务，全程加密，每台设备配对一次就行。

## 文档

文档目前只有英文。

| 我想 | 看这里 |
|---|---|
| 安装、卸载，或者查看数据存在哪里 | [docs/install.md](docs/install.md) |
| 在 Linux 上运行服务 | [docs/server.md](docs/server.md) |
| 了解怎么更新 | [docs/update.md](docs/update.md) |
| 了解它会记住什么 | [docs/memory.md](docs/memory.md) |
| 了解它怎么跟进任务 | [docs/follow-ups.md](docs/follow-ups.md) |
| 和别人共用一台主机 | [docs/multi-user.md](docs/multi-user.md) |
| 构建 iOS 应用 | [apps/ios/README.md](apps/ios/README.md) |
| 了解整体结构 | [docs/architecture.md](docs/architecture.md) |

## 参与贡献

欢迎提 issue 和 PR，改动较大时请先开一个 issue 聊聊。先看 [CONTRIBUTING.md](CONTRIBUTING.md) 和[行为准则](CODE_OF_CONDUCT.md)。运行 `pnpm demo`，不用登录就能打开一个带示例数据的 Gooko。

## 许可

[Apache License 2.0](LICENSE)。Gooko 的名称、图标和角色形象不在许可范围内，见 [TRADEMARKS.md](TRADEMARKS.md)，里面也写了 fork 需要改什么。部分界面组件和图标有各自的许可，见 [NOTICE](NOTICE)。
