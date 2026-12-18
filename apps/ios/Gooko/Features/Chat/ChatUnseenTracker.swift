import SwiftUI

/// Counts newly appended assistant/notice items that arrived after a watermark item while the user was scrolled up.
enum ChatUnseenTracker {
    static func countUnseen(in items: [DisplayItem], after lastSeenId: String?) -> Int {
        guard let lastSeenId, let anchorIndex = items.lastIndex(where: { $0.id == lastSeenId }) else {
            return 0
        }
        let nextIndex = items.index(after: anchorIndex)
        guard nextIndex < items.endIndex else { return 0 }
        var count = 0
        for item in items[nextIndex...] {
            switch item {
            case .assistant, .notice, .routineResult, .runResultCards:
                count += 1
            case .user, .compaction, .trigger:
                break
            }
        }
        return min(100, count)
    }
}

/// Zero-allocation O(1) key for observing display-item list tail changes without copying all item IDs on every render.
struct DisplayItemsTailKey: Equatable {
    let count: Int
    let lastId: String?

    init(_ items: [DisplayItem]) {
        self.count = items.count
        self.lastId = items.last?.id
    }
}

/// Floating Liquid Glass scroll-to-bottom button. A blue dot says something new is below (messages that arrived while
/// scrolled up, or a reply still coming), as on desktop; how many is left to VoiceOver.
struct ChatScrollToBottomButton: View {
    let unseenCount: Int
    let showLiveDot: Bool
    let action: () -> Void

    private var hasNew: Bool { unseenCount > 0 || showLiveDot }

    var body: some View {
        Button(action: action) {
            Image(systemName: "chevron.down")
                .font(GookoFont.secondarySemibold)
                .offset(y: 0.5)
                .frame(width: 30, height: 30)
                // On the 30pt label, not the button: the glass circle around it is smaller than the button's bounds,
                // whose corner left the dot floating outside it. Here it sits just inside the rim, top right.
                .overlay(alignment: .topTrailing) {
                    if hasNew {
                        Circle()
                            .fill(Color.blue)
                            .frame(width: 8, height: 8)
                            .offset(x: 1, y: -1)
                            .allowsHitTesting(false)
                            .motionTransition(.scale.combined(with: .opacity))
                    }
                }
        }
        .buttonStyle(.glass)
        .buttonBorderShape(.circle)
        .accessibilityLabel(L10n.t("chat.scrollBottomA11y"))
        .accessibilityValue(unseenCount > 0 ? L10n.plural("home.unreadCountA11y", count: unseenCount) : "")
        .padding(.trailing, 13)
        .padding(.bottom, 4)
        .motionTransition(.opacity.combined(with: .scale(scale: 0.85)))
    }
}
