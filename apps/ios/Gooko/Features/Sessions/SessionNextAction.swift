import Foundation

/// What to ask next in a ready, idle task (the same steps as the desktop's `ConversationHeader.tsx`), sent as the
/// person's own message. Nothing for a merged pull request: finishing the task is always there, below.
struct SessionNextAction: Equatable {
    let title: String
    let symbol: String
    let prompt: String

    static func resolve(conversation: ConversationInfo, info: JSONValue?) -> SessionNextAction? {
        guard conversation.kind == "session",
            conversation.setup == "ready",
            !conversation.running,
            let info,
            let git = info["git"]
        else { return nil }

        if let pr = git["pr"], let number = pr["number"]?.intValue {
            let state = pr["state"]?.stringValue?.uppercased() ?? ""
            if state == "OPEN" {
                let url = pr["url"]?.stringValue ?? conversation.pr?.url ?? ""
                if pr["mergeable"]?.stringValue?.uppercased() == "CONFLICTING" {
                    let base = info["base"]?.stringValue ?? pr["baseRef"]?.stringValue ?? "main"
                    return SessionNextAction(
                        title: L10n.t("session.next.resolveConflicts"),
                        symbol: "arrow.triangle.branch",
                        prompt: buildResolveConflictsPrompt(number: number, url: url, base: base, info: info)
                    )
                }
                if (pr["checks"]?["failed"]?.intValue ?? 0) > 0 {
                    return SessionNextAction(
                        title: L10n.t("session.next.fixCi"),
                        symbol: "wrench.and.screwdriver",
                        prompt: buildFixCiPrompt(number: number, url: url, pr: pr, info: info)
                    )
                }
                if pr["reviewDecision"]?.stringValue?.uppercased() == "CHANGES_REQUESTED" {
                    return SessionNextAction(
                        title: L10n.t("session.next.addressReviews"),
                        symbol: "text.bubble",
                        prompt: buildReviewFeedbackPrompt(number: number, url: url, info: info)
                    )
                }
            }
            return nil
        }

        let isWorktree = info["worktree"]?.boolValue == true
        let dirty = git["dirty"]?.intValue ?? 0
        let ahead = git["ahead"]?.intValue ?? 0
        if isWorktree && (dirty > 0 || ahead > 0) {
            return SessionNextAction(
                title: L10n.t("session.next.commitAndPr"),
                symbol: "arrow.up.circle",
                prompt: buildPrPrompt(info: info)
            )
        }
        return nil
    }

    // These go out as the person's own message, so in the interface language: the reply language follows their messages.
    private static var inEnglish: Bool { L10n.currentLanguage == .en }

    private static func workspaceNote(_ info: JSONValue) -> String {
        guard let cwd = info["cwd"]?.stringValue,
            let primary = info["primaryCwd"]?.stringValue,
            cwd != primary
        else { return "" }
        return inEnglish ? " (working folder: \(cwd))" : "（工作区目录：\(cwd)）"
    }

    private static func buildPrPrompt(info: JSONValue) -> String {
        let repoHint = workspaceNote(info)
        if inEnglish {
            let baseHint = info["base"]?.stringValue.map { " (base branch: \($0))" } ?? ""
            return
                "Review the changes on the current branch\(repoHint)\(baseHint) and run the checks it needs. Commit anything uncommitted with a clear message, push the branch, open a pull request the way this project does, then send me its link."
        }
        let baseHint = info["base"]?.stringValue.map { "（基础分支：\($0)）" } ?? ""
        return
            "请检查当前分支的改动\(repoHint)\(baseHint)，运行必要的验证/类型检查；若有未提交修改请整理清晰提交信息并 commit，然后推送分支并按项目规范创建 Pull Request，完成后把 PR 链接贴给我。"
    }

    private static func buildFixCiPrompt(number: Int, url: String, pr: JSONValue, info: JSONValue) -> String {
        let failed = (pr["checks"]?["items"]?.arrayValue ?? []).filter { $0["status"]?.stringValue == "fail" }
        let list = failed.compactMap { item -> String? in
            guard let name = item["name"]?.stringValue else { return nil }
            let itemUrl = item["url"]?.stringValue
            return itemUrl.map { "- \(name) (\($0))" } ?? "- \(name)"
        }.joined(separator: "\n")
        let repoHint = workspaceNote(info)
        if inEnglish {
            let details = list.isEmpty ? "- see gh pr checks \(url)" : list
            return
                "CI failed on PR #\(number) (\(url))\(repoHint):\n\(details)\nRead the failing logs, find the cause and fix it; push once the checks pass locally."
        }
        let details = list.isEmpty ? "- 请用 gh pr checks \(url) 查看失败项" : list
        return "PR #\(number) (\(url))\(repoHint) 的 CI 检查失败了：\n\(details)\n请拉取失败日志定位根因并修复，验证通过后提交并推送更新。"
    }

    private static func buildReviewFeedbackPrompt(number: Int, url: String, info: JSONValue) -> String {
        let repoHint = workspaceNote(info)
        if inEnglish {
            return
                "Go through the latest review comments on PR #\(number) (\(url))\(repoHint) one by one, fix what is reasonable, check locally, push, then tell me what you did with each."
        }
        return "请检查 PR #\(number) (\(url))\(repoHint) 上最新的 review 意见和评论，逐条分析并修复合理建议，本地验证后提交推送，最后汇总每条意见的处理结果给我。"
    }

    private static func buildResolveConflictsPrompt(number: Int, url: String, base: String, info: JSONValue) -> String {
        let repoHint = workspaceNote(info)
        if inEnglish {
            return
                "PR #\(number) (\(url))\(repoHint) conflicts with \(base). Pull the latest \(base) into the current branch, resolve every conflict, run the checks, and push once it is right."
        }
        return "PR #\(number) (\(url))\(repoHint) 与 \(base) 存在合并冲突。请拉取最新 \(base) 并同步到当前分支，妥善解决所有冲突后运行验证/类型检查，确认无误后推送更新。"
    }
}
