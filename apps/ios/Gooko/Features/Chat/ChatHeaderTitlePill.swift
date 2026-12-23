import SwiftUI

/// The chat's title in the bar: avatar, title, and a single crisp subtitle (done, PR number, or branch).
/// Tapping opens a task's details so the top-right toolbar stays uncluttered.
struct ChatHeaderTitlePill: View {
    let info: ConversationInfo?
    let assistant: AssistantInfo?
    /// What it is called until its own title is known.
    let title: String?
    var onTap: (() -> Void)? = nil
    /// The label of the title menu (`ChatSwitcherMenu`): a down chevron, and pressable glass.
    var isMenu = false
    /// Someone in that menu has something unread.
    var hasNews = false

    var body: some View {
        let isMain = info?.kind == "main"
        // Gooko always shows a picture; an assistant only one of its own (no initials in the bar).
        let spec = isMain ? info?.avatar : assistant?.avatar
        let hasAvatar = isMain || (info?.kind == "assistant" && AvatarFace.of(spec, isMain: false) != .initials)
        let branch = info?.branch.flatMap { $0.isEmpty ? nil : $0 }
        let isDone = info?.doneAt != nil
        let pr = info?.pr
        let hasSubtitle = isDone || pr != nil || branch != nil

        let pill = HStack(spacing: 8) {
            if hasAvatar {
                // 6 pt in from the pill's edge all round (concentric with the capsule).
                AvatarPicture(spec: spec, isMain: isMain) { Color(uiColor: ChatPalette.assistantBubbleFill) }
                    .frame(width: 32, height: 32)
                    .clipShape(Circle())
            }

            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 4) {
                    Text(info?.title ?? title ?? L10n.t("chat.fallbackTitle"))
                        .font(hasSubtitle ? GookoFont.secondarySemibold : GookoFont.bodySemibold)
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                    if hasNews {
                        Circle().fill(.blue)
                            .frame(width: 6, height: 6)
                            .accessibilityHidden(true)
                    }
                    if isMenu {
                        Image(systemName: "chevron.down")
                            .font(GookoFont.badgeSemibold)
                            .foregroundStyle(.tertiary)
                            .accessibilityHidden(true)
                    } else if onTap != nil {
                        Image(systemName: "chevron.right")
                            .font(GookoFont.badgeSemibold)
                            .foregroundStyle(.tertiary)
                            .accessibilityHidden(true)
                    }
                }
                if isDone {
                    Text(L10n.t("tasks.reason.done"))
                        .font(GookoFont.badgeMedium)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                } else if let pr {
                    PrNumberLabel(pr: pr)
                } else if let branch {
                    Text(branch)
                        .font(GookoFont.badgeMono)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }
        }
        .padding(.leading, hasAvatar ? 6 : 14)
        .padding(.trailing, 14)
        .frame(height: 44)
        .glassEffect(onTap != nil || isMenu ? .regular.interactive() : .regular, in: .capsule)
        .overlay(
            Capsule()
                .strokeBorder(Color.primary.opacity(0.06), lineWidth: 0.5)
        )

        if let onTap {
            Button(action: onTap) {
                pill
            }
            .buttonStyle(.plain)
            .accessibilityHint(L10n.t("session.detail.title"))
        } else {
            pill
        }
    }
}
