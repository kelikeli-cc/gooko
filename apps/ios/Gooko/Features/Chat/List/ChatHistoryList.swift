import SwiftUI
import UIKit

/// SwiftUI host for `ChatHistoryController`. Only rarely-changing values pass through here: messages and the
/// streaming draft reach the controller by observing the view model directly.
struct ChatHistoryList: UIViewControllerRepresentable {
    let appState: AppState
    let viewModel: ConversationViewModel
    let bubbleTone: ChatBubbleTone
    /// Assistants whose `@Name` shows as a chip.
    var mentions: [MentionTarget] = []
    let isGenerating: Bool
    /// When the conversation's active run opened (`ConversationInfo.runStartedAt`), while it runs.
    var runStartedAt: Double? = nil
    /// Bump to scroll to the newest message.
    let scrollToBottomTick: Int
    /// Target row id + monotonic nonce for search jump scrolling.
    var jumpRowId: String? = nil
    var jumpNonce: Int = 0
    /// Space the bars, the composer and the keyboard cover; the list itself runs full screen beneath them.
    let insets: EdgeInsets
    var onNearBottomChange: (Bool) -> Void
    var onNearTopEdgeChange: (Bool) -> Void
    var onNeedOlder: () -> Void
    var onContinue: () -> Void
    var onSelectText: (String) -> Void
    var onSaveAsTask: (String) -> Void = { _ in }
    var onDone: (String) -> Void = { _ in }

    final class Coordinator {
        var scrollToBottomTick = 0
        var jumpNonce = 0
        var language: ResolvedLanguage = L10n.currentLanguage
        var isUpdatingFromSwiftUI = false
        var pendingEdgeSync = false
        var pendingNeedOlder = false
    }

    func makeCoordinator() -> Coordinator {
        let coordinator = Coordinator()
        coordinator.scrollToBottomTick = scrollToBottomTick
        coordinator.jumpNonce = jumpNonce
        return coordinator
    }

    func makeUIViewController(context: Context) -> ChatHistoryController {
        let controller = ChatHistoryController(appState: appState, viewModel: viewModel)
        context.coordinator.isUpdatingFromSwiftUI = true
        defer {
            context.coordinator.isUpdatingFromSwiftUI = false
            flushPendingCallbacks(from: controller, coordinator: context.coordinator)
        }
        wire(controller, coordinator: context.coordinator)
        controller.bubbleTone = bubbleTone
        controller.mentionTargets = mentions
        controller.isGenerating = isGenerating
        controller.runStartedAt = runStartedAt
        controller.setInsets(top: insets.top, bottom: insets.bottom)
        return controller
    }

    func updateUIViewController(_ controller: ChatHistoryController, context: Context) {
        context.coordinator.isUpdatingFromSwiftUI = true
        defer {
            context.coordinator.isUpdatingFromSwiftUI = false
            flushPendingCallbacks(from: controller, coordinator: context.coordinator)
        }
        wire(controller, coordinator: context.coordinator)
        controller.bubbleTone = bubbleTone
        controller.mentionTargets = mentions
        controller.isGenerating = isGenerating
        controller.runStartedAt = runStartedAt
        controller.setInsets(top: insets.top, bottom: insets.bottom)
        let currentLang = AppLanguage.shared.resolved
        if context.coordinator.language != currentLang {
            context.coordinator.language = currentLang
            controller.scheduleUpdate()
        }
        if context.coordinator.scrollToBottomTick != scrollToBottomTick {
            context.coordinator.scrollToBottomTick = scrollToBottomTick
            controller.scrollToBottom()
            // Always mirror the controller's latest bottom state back to SwiftUI after this update pass,
            // even if `controller.nearBottom` was already true before the tap.
            context.coordinator.pendingEdgeSync = true
        }
        if context.coordinator.jumpNonce != jumpNonce {
            context.coordinator.jumpNonce = jumpNonce
            if let jumpRowId {
                controller.jumpToRow(id: jumpRowId)
                context.coordinator.pendingEdgeSync = true
            }
        }
    }

    private func wire(_ controller: ChatHistoryController, coordinator: Coordinator) {
        let nearBottom = onNearBottomChange
        let nearTopEdge = onNearTopEdgeChange
        let needOlder = onNeedOlder
        controller.onNearBottomChange = { [weak coordinator] value in
            if coordinator?.isUpdatingFromSwiftUI == true {
                coordinator?.pendingEdgeSync = true
            } else {
                nearBottom(value)
            }
        }
        controller.onNearTopEdgeChange = { [weak coordinator] value in
            if coordinator?.isUpdatingFromSwiftUI == true {
                coordinator?.pendingEdgeSync = true
            } else {
                nearTopEdge(value)
            }
        }
        controller.onNeedOlder = { [weak coordinator] in
            if coordinator?.isUpdatingFromSwiftUI == true {
                coordinator?.pendingNeedOlder = true
            } else {
                needOlder()
            }
        }
        controller.onContinue = onContinue
        controller.onSelectText = onSelectText
        controller.onSaveAsTask = onSaveAsTask
        controller.onDone = onDone
    }

    private func flushPendingCallbacks(from controller: ChatHistoryController, coordinator: Coordinator) {
        let syncEdges = coordinator.pendingEdgeSync
        let needOlder = coordinator.pendingNeedOlder
        guard syncEdges || needOlder else { return }
        coordinator.pendingEdgeSync = false
        coordinator.pendingNeedOlder = false
        let nearBottom = onNearBottomChange
        let nearTopEdge = onNearTopEdgeChange
        let needOlderAction = onNeedOlder
        // Defer past SwiftUI's current representable update pass so `@State` writes are never dropped.
        DispatchQueue.main.async { [weak controller] in
            guard let controller else { return }
            if syncEdges {
                nearBottom(controller.nearBottom)
                nearTopEdge(controller.nearTopEdge)
            }
            if needOlder {
                needOlderAction()
            }
        }
    }
}

/// "选择文本": the message in a plain selectable text view (the list itself draws text and does not select).
struct ChatTextSelectionSheet: View {
    let text: String
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            SelectableTextView(text: text)
                .navigationTitle(L10n.t("chat.selectText"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        ConfirmButton(title: L10n.t("common.done")) { dismiss() }
                    }
                }
        }
    }
}

private struct SelectableTextView: UIViewRepresentable {
    let text: String

    func makeUIView(context _: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.font = UIFont.preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.textContainerInset = UIEdgeInsets(top: 16, left: 12, bottom: 24, right: 12)
        view.text = text
        return view
    }

    func updateUIView(_ view: UITextView, context _: Context) {
        if view.text != text { view.text = text }
    }
}

/// Identifiable wrapper for SwiftUI's `item:` presentation.
struct ChatPresentedText: Identifiable {
    let id = UUID()
    let text: String
}
