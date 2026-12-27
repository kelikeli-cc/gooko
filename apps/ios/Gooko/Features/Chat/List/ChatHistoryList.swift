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
    var onSelectText: (ChatPresentedText) -> Void
    var onQuote: ((MessageQuote) -> Void)?
    var onOpenQuote: (Int) -> Void
    /// Messages being chosen for an image, once "Share" in a menu (`onShare`) began it.
    var sharing: ChatShareSession?
    var onShare: (ChatShareSession) -> Void = { _ in }
    var onDone: (String) -> Void = { _ in }
    /// Once: the first messages are on screen, or it has loaded and has none to show.
    var onShown: () -> Void = {}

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
        // After the update pass it may come in.
        controller.onShown = { [onShown] in DispatchQueue.main.async(execute: onShown) }
        controller.bubbleTone = bubbleTone
        controller.mentionTargets = mentions
        controller.isGenerating = isGenerating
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
        controller.setInsets(top: insets.top, bottom: insets.bottom)
        controller.sharing = sharing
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
        controller.onQuote = onQuote
        controller.onOpenQuote = onOpenQuote
        controller.onShare = onShare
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
