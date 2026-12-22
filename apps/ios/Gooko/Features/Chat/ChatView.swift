import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

public struct ChatView: View {
    @Bindable var appState: AppState
    @Environment(\.scenePhase) private var scenePhase
    let conversationId: String
    let initialJumpSeq: Int?
    let isArchivedRoute: Bool
    let archivedTitle: String?

    @State private var draftText = ""
    @State var attachNotice: String?
    @State var stagedAttachments: [StagedAttachment] = []
    @State private var isSending = false
    @State private var sendError: String?
    @State private var pendingRetryKey: String?
    /// What `pendingRetryKey` was used for (`sendSignature`): the key only goes with that same message again.
    @State private var pendingRetryText: String?
    @State private var isNearBottom = true
    @State private var isNearTopEdge = false
    @State private var scrollToBottomTick = 0
    @State private var unseenWhileScrolledUp = 0
    @State private var lastSeenBottomItemId: String?
    @State private var hasLiveReplyBelow = false
    @State private var copiedToastNonce = 0
    @State private var showCopiedToast = false
    @State private var jumpRowId: String?
    @State private var jumpNonce = 0
    @State private var showInChatSearch = false
    @State private var inChatQuery = ""
    @State private var inChatMatches: [SearchMessageHit] = []
    @State private var inChatTotalMatches = 0
    @State private var inChatMatchIndex = 0
    @State private var inChatSearching = false
    @State private var inChatJumpTask: Task<Void, Never>?
    @FocusState private var isSearchFieldFocused: Bool
    @State private var safeFrame: CGRect = .zero
    @State private var listFrame: CGRect = .zero
    @State private var selectionText: ChatPresentedText?
    @State private var newTaskSeed: NewTaskSeed?
    /// Idempotency key of a “继续” whose outcome is unknown, reused on the next tap so the host runs it once.
    @State private var continueRetryKey: String?
    @State private var isSendingContinue = false
    @State private var showSessionDetail = false
    @State private var showDecisionSheet = false
    @State private var autoPresentedDecisionCallId: String?
    @State private var submittingDecisionCallId: String?
    @State private var inFlightDecisionCallId: String?
    @State private var queueEditor = ChatQueueEditor()

    @State private var sendHapticTick = 0
    @State private var warningHapticTick = 0
    @State var errorHapticTick = 0
    @State private var turnCompleteHapticTick = 0
    @State private var attentionHapticTick = 0

    @State private var isInputFocused = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.switchConversation) private var switchConversation

    public init(
        appState: AppState,
        conversationId: String,
        initialJumpSeq: Int? = nil,
        isArchived: Bool = false,
        archivedTitle: String? = nil
    ) {
        self.appState = appState
        self.conversationId = conversationId
        self.initialJumpSeq = initialJumpSeq
        self.isArchivedRoute = isArchived
        self.archivedTitle = archivedTitle
        _draftText = State(initialValue: appState.draftStore.text(for: conversationId))
        _stagedAttachments = State(initialValue: appState.draftStore.attachments(for: conversationId))
    }

    private var viewModel: ConversationViewModel {
        appState.viewModel(for: conversationId)
    }

    private var conversationInfo: ConversationInfo? {
        appState.conversations.first(where: { $0.id == conversationId }) ?? viewModel.archivedInfo
    }

    private var isArchived: Bool {
        isArchivedRoute || conversationInfo?.setup == "archived"
    }

    private var assistantInfo: AssistantInfo? {
        appState.assistants.first(where: { $0.conversationId == conversationId })
    }

    /// `state.running` only indicates the Pi child process is warm/alive; `state.streaming` (or `info.running`)
    /// is the authoritative flag for an actively generating turn (aligned with desktop `ConversationPage.tsx:166`).
    private var isGenerating: Bool {
        viewModel.state.streaming || (conversationInfo?.running == true)
    }

    /// The card to show: once its turn has ended, or now when the running turn waits on it (`inTurn`).
    private var activePendingDecisions: PendingDecisionBatch? {
        guard !isArchived,
            conversationInfo?.setup != "preparing",
            conversationInfo?.setup != "failed",
            let batch = viewModel.pendingDecisions,
            !isGenerating || batch.inTurn,
            (!batch.submitting || inFlightDecisionCallId == batch.callId),
            batch.callId != submittingDecisionCallId
        else { return nil }
        return batch
    }

    /// What the bars, the composer and the keyboard cover of the full-screen list.
    private var listInsets: EdgeInsets {
        guard safeFrame.height > 0, listFrame.height > 0 else { return EdgeInsets() }
        return EdgeInsets(
            top: max(0, safeFrame.minY - listFrame.minY), leading: 0, bottom: max(0, listFrame.maxY - safeFrame.maxY),
            trailing: 0)
    }

    /// An assistant's chat: the one before it, on a button in the bar.
    private var otherAssistant: ConversationInfo? {
        guard switchConversation != nil, !isArchived, ["main", "assistant"].contains(conversationInfo?.kind) else {
            return nil
        }
        return RecentAssistants.other(
            than: conversationId, recent: appState.recentAssistantIds, assistants: appState.conversations.homeAssistants
        )
    }

    /// On the back button. Not the assistants when the bar has their dots, nor finished tasks, which Home says nothing of.
    private var otherUnreadCount: Int {
        let shown =
            appState.tasks.filter(\.isDone).compactMap(\.sessionId)
            + (otherAssistant == nil ? [] : appState.conversations.homeAssistants.map(\.id))
        return appState.conversations.count {
            $0.unread && $0.id != conversationId && $0.setup != "archived" && !shown.contains($0.id)
        }
    }

    private var composerPlaceholder: String {
        if let title = conversationInfo?.title, !title.isEmpty {
            return L10n.t("chat.askPlaceholder", title)
        }
        return L10n.t("chat.messagePlaceholder")
    }

    public var body: some View {
        // The safe region (between the bars, the composer and the keyboard), measured by a clear view that respects
        // it; the list runs full screen in front and keeps its messages inside that region with content insets.
        Color.clear
            .background(Color(uiColor: ChatPalette.canvasBackground).ignoresSafeArea())
            .onGeometryChange(for: CGRect.self) {
                $0.frame(in: .global)
            } action: {
                safeFrame = $0
            }
            .overlay {
                ChatHistoryList(
                    appState: appState,
                    viewModel: viewModel,
                    bubbleTone: ChatBubbleTone.resolve(
                        conversationId: conversationId, kind: conversationInfo?.kind, avatar: assistantInfo?.avatar),
                    mentions: MentionTarget.targets(
                        appState.assistants, home: appState.conversations.first { $0.kind == "main" }),
                    isGenerating: isGenerating,
                    runStartedAt: conversationInfo?.running == true ? conversationInfo?.runStartedAt : nil,
                    scrollToBottomTick: scrollToBottomTick,
                    jumpRowId: jumpRowId,
                    jumpNonce: jumpNonce,
                    insets: listInsets,
                    onNearBottomChange: { near in
                        isNearBottom = near
                        if near {
                            unseenWhileScrolledUp = 0
                            hasLiveReplyBelow = false
                            lastSeenBottomItemId = viewModel.displayItems.last?.id
                        } else {
                            if lastSeenBottomItemId == nil {
                                lastSeenBottomItemId = viewModel.displayItems.last?.id
                            }
                            if isGenerating && !viewModel.anchorHasNewer {
                                hasLiveReplyBelow = true
                            }
                        }
                    },
                    onNearTopEdgeChange: { isNearTopEdge = $0 },
                    onNeedOlder: { loadOlderHistoryIfNeeded() },
                    onContinue: { Task { await sendContinue() } },
                    onSelectText: { selectionText = ChatPresentedText(text: $0) },
                    onSaveAsTask: { text in
                        newTaskSeed = NewTaskSeed(
                            project: conversationInfo?.project,
                            who: conversationInfo?.kind == "assistant" ? conversationInfo?.id : nil,
                            text: text.trimmingCharacters(in: .whitespacesAndNewlines))
                    },
                    onCopied: {
                        copiedToastNonce += 1
                        withAnimation(.snappy(duration: 0.2)) { showCopiedToast = true }
                    }
                )
                .onGeometryChange(for: CGRect.self) {
                    $0.frame(in: .global)
                } action: {
                    listFrame = $0
                }
                // The list draws its own progressive blur under the bars and the composer (ChatEdgeBlurView).
                .ignoresSafeArea()
            }
            .overlay {
                if !viewModel.loaded {
                    ChatLoadingSkeletonView()
                        .transition(.opacity)
                } else if viewModel.displayItems.isEmpty && viewModel.outgoing.isEmpty && !isGenerating
                    && !viewModel.state.isCompacting
                {
                    ContentUnavailableView(
                        conversationInfo?.title ?? L10n.t("chat.startConversation"),
                        systemImage: "bubble.left.and.bubble.right"
                    )
                }
            }
            // Overlays, not rows: nothing here moves the messages.
            .overlay(alignment: .top) {
                ZStack {
                    if let error = viewModel.compactionError {
                        Button {
                            viewModel.dismissCompactionError()
                        } label: {
                            Label(L10n.t("chat.compactionError", error), systemImage: "exclamationmark.circle")
                                .font(GookoFont.meta)
                                .lineLimit(2)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 8)
                        }
                        .buttonStyle(.plain)
                        .glassEffect(.regular, in: .capsule)
                        .padding(.horizontal, 16)
                        .padding(.top, 8)
                        .motionTransition(.move(edge: .top).combined(with: .opacity))
                        .task(id: error) {
                            try? await Task.sleep(for: .seconds(5))
                            guard !Task.isCancelled else { return }
                            viewModel.dismissCompactionError()
                        }
                    } else if let queueNotice = queueEditor.noticeMessage {
                        ChatQueueNoticeToast(message: queueNotice) {
                            if queueEditor.noticeMessage == queueNotice { queueEditor.noticeMessage = nil }
                        }
                    } else if showCopiedToast {
                        Label(L10n.t("common.copied"), systemImage: "checkmark")
                            .font(GookoFont.metaMedium)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .glassEffect(.regular, in: .capsule)
                            .padding(.top, 8)
                            .motionTransition(.move(edge: .top).combined(with: .opacity))
                            .task(id: copiedToastNonce) {
                                try? await Task.sleep(for: .seconds(1.3))
                                guard !Task.isCancelled else { return }
                                withAnimation(.easeOut(duration: 0.2)) { showCopiedToast = false }
                            }
                    } else if viewModel.loadingHistory && isNearTopEdge {
                        ProgressView()
                            .controlSize(.small)
                            .padding(8)
                            .glassEffect(.regular, in: .circle)
                            .padding(.top, 8)
                            .transition(.opacity)
                    }
                }
                .animation(.easeOut(duration: 0.15), value: viewModel.loadingHistory && isNearTopEdge)
            }
            .overlay(alignment: .bottom) {
                ZStack {
                    if viewModel.anchorHasNewer && viewModel.loaded {
                        Button {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            appState.exitAnchorMode(conversation: conversationId)
                            unseenWhileScrolledUp = 0
                            hasLiveReplyBelow = false
                            lastSeenBottomItemId = viewModel.displayItems.last?.id
                            scrollToBottomTick += 1
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: "arrow.down")
                                    .font(GookoFont.badgeSemibold)
                                Text(L10n.t("chat.jumpLatest"))
                                    .font(GookoFont.metaSemibold)
                            }
                            .padding(.horizontal, 14)
                            .frame(height: 34)
                        }
                        .buttonStyle(.glass)
                        .buttonBorderShape(.capsule)
                        .padding(.bottom, 12)
                        .motionTransition(.opacity.combined(with: .scale(scale: 0.9)))
                    }
                }
                .animation(.snappy(duration: 0.2), value: viewModel.anchorHasNewer)
            }
            .overlay(alignment: .bottomTrailing) {
                ZStack {
                    if !viewModel.anchorHasNewer && !isNearBottom && viewModel.loaded {
                        ChatScrollToBottomButton(
                            unseenCount: unseenWhileScrolledUp,
                            showLiveDot: isGenerating || hasLiveReplyBelow
                        ) {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            unseenWhileScrolledUp = 0
                            hasLiveReplyBelow = false
                            lastSeenBottomItemId = viewModel.displayItems.last?.id
                            scrollToBottomTick += 1
                        }
                    }
                }
                .animation(.snappy(duration: 0.2), value: isNearBottom)
                .animation(.snappy(duration: 0.2), value: unseenWhileScrolledUp)
                .animation(.snappy(duration: 0.2), value: isGenerating || hasLiveReplyBelow)
                .onChange(of: DisplayItemsTailKey(viewModel.displayItems)) { _, _ in
                    if isNearBottom || viewModel.anchorHasNewer {
                        lastSeenBottomItemId = viewModel.displayItems.last?.id
                        unseenWhileScrolledUp = 0
                        hasLiveReplyBelow = false
                    } else {
                        unseenWhileScrolledUp = ChatUnseenTracker.countUnseen(
                            in: viewModel.displayItems, after: lastSeenBottomItemId)
                    }
                }
                .onChange(of: isGenerating) { _, generating in
                    if generating && !isNearBottom && !viewModel.anchorHasNewer {
                        hasLiveReplyBelow = true
                    }
                }
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                VStack(spacing: 6) {
                    if showInChatSearch {
                        inChatSearchBar
                            .padding(.horizontal, 12)
                            .padding(.top, 6)
                            .motionTransition(.move(edge: .top).combined(with: .opacity))
                    }
                    if appState.presentedStatus != .connected {
                        HStack(spacing: 10) {
                            if appState.presentedStatus.isTerminalError {
                                Image(systemName: "exclamationmark.triangle.fill")
                                    .font(GookoFont.meta)
                                    .foregroundStyle(.orange)
                            } else if appState.presentedStatus == .connecting {
                                ProgressView()
                                    .controlSize(.mini)
                            } else {
                                Image(systemName: "wifi.slash")
                                    .font(GookoFont.badgeMedium)
                                    .foregroundStyle(.secondary)
                            }
                            Text(appState.presentedStatus.displayLabel)
                                .font(GookoFont.metaMedium)
                                .foregroundStyle(.primary)
                                .lineLimit(1)
                            if !appState.presentedStatus.isTerminalError {
                                Button {
                                    appState.reconnectNow()
                                } label: {
                                    HStack(spacing: 4) {
                                        Image(systemName: "arrow.clockwise")
                                            .font(GookoFont.badgeSemibold)
                                        Text(L10n.t("common.retry"))
                                            .font(GookoFont.badgeSemibold)
                                    }
                                    .foregroundStyle(.primary)
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 5)
                                    .background(Color(.tertiarySystemFill), in: Capsule())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(.leading, 14)
                        .padding(.trailing, appState.presentedStatus.isTerminalError ? 14 : 6)
                        .padding(.vertical, 6)
                        .glassEffect(.regular, in: .capsule)
                        .padding(.top, 6)
                        .frame(maxWidth: .infinity)
                    }
                }
                .animation(.snappy(duration: 0.2), value: showInChatSearch)
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                VStack(spacing: 6) {
                    ChatJobsPill(
                        appState: appState, conversationId: conversationId,
                        running: isArchived ? 0 : conversationInfo?.runningJobs ?? 0, isTyping: isInputFocused)
                    if !viewModel.interrupted.isEmpty {
                        interruptedBanner
                            .padding(.horizontal, 16)
                    }
                    if let sendError {
                        sendErrorRow(sendError)
                            .padding(.horizontal, 16)
                    }
                    if !isArchived,
                        !viewModel.queuedMessages.isEmpty || viewModel.handoff.contains(where: { $0.mode != "prompt" })
                    {
                        ChatQueueDockView(
                            appState: appState,
                            queue: viewModel.queuedMessages,
                            waiting: viewModel.handoff.filter { $0.mode != "prompt" }.map(\.asQueued),
                            waitingLabel: viewModel.state.isCompacting
                                ? L10n.t("queue.afterCompaction") : L10n.t("queue.sending"),
                            editingId: queueEditor.editingItem?.id,
                            busyItemId: queueEditor.busyItemId,
                            onSteerNow: { item in
                                Task {
                                    if let e = await queueEditor.steerNow(
                                        item, appState: appState, conversationId: conversationId)
                                    {
                                        sendError = e; errorHapticTick += 1
                                    }
                                }
                            },
                            onEdit: { item in
                                queueEditor.beginEdit(
                                    item, appState: appState, conversationId: conversationId, draftText: $draftText,
                                    stagedAttachments: $stagedAttachments, focus: $isInputFocused)
                            },
                            onCancelEdit: {
                                queueEditor.cancelEdit(
                                    appState: appState, conversationId: conversationId, draftText: $draftText,
                                    stagedAttachments: $stagedAttachments)
                            },
                            onDelete: { item in
                                Task {
                                    if let e = await queueEditor.deleteItem(
                                        item, appState: appState, conversationId: conversationId, draftText: $draftText,
                                        stagedAttachments: $stagedAttachments)
                                    {
                                        sendError = e; errorHapticTick += 1
                                    }
                                }
                            },
                            onClearAll: {
                                Task {
                                    if let e = await queueEditor.clearAll(
                                        appState: appState, conversationId: conversationId, draftText: $draftText,
                                        stagedAttachments: $stagedAttachments)
                                    {
                                        sendError = e; errorHapticTick += 1
                                    }
                                }
                            },
                            onPreviewImages: { queueEditor.previewPayload = $0 }
                        )
                    }
                    if let batch = activePendingDecisions {
                        Button {
                            isInputFocused = false
                            showDecisionSheet = true
                        } label: {
                            HStack(spacing: 8) {
                                Image(systemName: "questionmark.circle")
                                    .font(GookoFont.secondaryMedium)
                                    .foregroundStyle(.secondary)
                                Text(batch.questions.first?.header ?? L10n.t("chat.decisionPending"))
                                    .font(GookoFont.metaSemibold)
                                    .foregroundStyle(.primary)
                                    .lineLimit(1)
                                Spacer(minLength: 8)
                                Text(
                                    batch.questions.count > 1
                                        ? L10n.t("chat.decisionCount", batch.questions.count)
                                        : L10n.t("chat.decisionTapReply")
                                )
                                .font(GookoFont.metaMedium)
                                .foregroundStyle(.secondary)
                                Image(systemName: "chevron.up")
                                    .font(GookoFont.badgeSemibold)
                                    .foregroundStyle(.secondary)
                            }
                            .padding(.horizontal, 14)
                            .frame(height: 36)
                            .contentShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .glassEffect(.regular.interactive(), in: .capsule)
                        .padding(.horizontal, 16)
                    }

                    if !isArchived {
                        ChatDockNotices(appState: appState, conversationId: conversationId, viewModel: viewModel)
                    }

                    if !isArchived, let secretRequest = viewModel.pendingSecretRequest {
                        ChatSecretRequestCard(appState: appState, request: secretRequest)
                            .id(secretRequest.id)
                    }

                    if isArchived {
                        HStack(spacing: 6) {
                            Image(systemName: "archivebox")
                                .font(GookoFont.meta)
                            Text(L10n.t("chat.archivedReadOnly"))
                                .font(GookoFont.meta)
                        }
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 16)
                        .frame(height: 36)
                        .glassEffect(.regular, in: .capsule)
                        .padding(.bottom, 10)
                    } else {
                        ChatComposerBar(
                            placeholder: composerPlaceholder,
                            text: $draftText,
                            stagedAttachments: $stagedAttachments,
                            isInputFocused: $isInputFocused,
                            isRunning: isGenerating,
                            // Stop also ends a compaction and drops what waits. A long-term conversation's compaction (after its
                            // run) shows only while something waits on it, and so does Stop.
                            canStop: !viewModel.handoff.isEmpty
                                || (viewModel.state.isCompacting && !viewModel.isLongTerm),
                            isConnected: appState.connectionStatus == .connected,
                            isSending: isSending || queueEditor.busyItemId != nil,
                            editingQueueItem: queueEditor.editingItem,
                            onSend: { Task { await performSend(mode: .prompt) } },
                            onQueue: { Task { await performSend(mode: .followUp) } },
                            onSaveQueueEdit: {
                                Task {
                                    if let e = await queueEditor.saveEdit(
                                        appState: appState, conversationId: conversationId, draftText: $draftText,
                                        stagedAttachments: $stagedAttachments)
                                    {
                                        sendError = e; errorHapticTick += 1
                                    } else {
                                        sendHapticTick += 1
                                    }
                                }
                            },
                            onCancelQueueEdit: {
                                queueEditor.cancelEdit(
                                    appState: appState, conversationId: conversationId, draftText: $draftText,
                                    stagedAttachments: $stagedAttachments)
                            },
                            onAbort: { Task { await performAbort() } },
                            attachNotice: $attachNotice,
                            onPickPhotos: handlePickedPhotos,
                            onPickFiles: { urls in Task { await handlePickedFiles(urls) } },
                            onPasteImages: { images in Task { await handlePastedImages(images) } },
                            onCapturePhoto: { image in Task { await handleCapturedPhoto(image) } },
                            onRetryAttachment: { id in retryStagedAttachment(id: id) },
                            onRemoveAttachment: { id in
                                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                                appState.draftStore.removeAttachment(id: id, for: conversationId)
                                stagedAttachments = appState.draftStore.attachments(for: conversationId)
                            },
                            onPreviewImages: { queueEditor.previewPayload = $0 }
                        )
                        .syncComposerDraft(
                            store: appState.draftStore,
                            conversationId: conversationId,
                            text: $draftText,
                            stagedAttachments: $stagedAttachments,
                            isInputFocused: isInputFocused,
                            paused: queueEditor.isEditing
                        )
                        .task(
                            id: stagedAttachments.filter {
                                $0.previewImage == nil
                                    && ($0.uploadedFile?.isRenderableInlineImage == true
                                        || $0.uploadedFile?.isVideo == true)
                            }.map(\.id)
                        ) {
                            guard !queueEditor.isEditing else { return }
                            await ComposerHostPreviews.load(stagedAttachments, appState: appState, key: conversationId)
                        }
                    }
                }
                .padding(.top, 10)
            }
            .navigationBarTitleDisplayMode(.inline)
            .navigationBarBackButtonHidden(otherUnreadCount > 0)
            .toolbar {
                if otherUnreadCount > 0 {
                    ToolbarItem(placement: .topBarLeading) {
                        ChatBackButton(unread: otherUnreadCount) { dismiss() }
                    }
                }
                ToolbarItem(placement: .principal) {
                    ChatTitleItem(
                        appState: appState,
                        conversationId: conversationId,
                        info: conversationInfo,
                        assistant: assistantInfo,
                        archivedTitle: archivedTitle,
                        isArchived: isArchived,
                        other: otherAssistant,
                        onSearch: toggleInChatSearch,
                        onLeave: { isInputFocused = false },
                        onOpenDetail: { showSessionDetail = true }
                    )
                }
                .sharedBackgroundVisibility(.hidden)
                if let otherAssistant {
                    ToolbarItem(placement: .topBarTrailing) {
                        ChatSwitchButton(
                            other: otherAssistant,
                            spec: appState.assistants.first { $0.conversationId == otherAssistant.id }?.avatar)
                    }
                    .sharedBackgroundVisibility(.hidden)
                } else {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button(action: toggleInChatSearch) { Image(systemName: "magnifyingglass") }
                            .accessibilityLabel(L10n.t("chat.searchInChatA11y"))
                    }
                }
            }
            .sheet(isPresented: $showSessionDetail) {
                if let info = conversationInfo {
                    SessionDetailSheet(
                        appState: appState,
                        conversation: info,
                        onSendPrompt: { prompt in
                            Task { await sendQuickPrompt(prompt) }
                        },
                        onArchived: { dismiss() }
                    )
                }
            }
            .sheet(isPresented: $showDecisionSheet) {
                if let batch = activePendingDecisions {
                    DecisionSheetView(batch: batch) { answers in
                        await submitDecisionAnswer(request: batch.callId, answers: answers)
                    } onApproveUpdate: {
                        await submitDecisionAnswer(request: $0, answers: nil)
                    }
                }
            }
            .onChange(
                of:
                    "\(viewModel.pendingDecisions?.callId ?? "")|\(activePendingDecisions?.callId ?? "")|\(viewModel.anchorHasNewer)"
            ) { _, _ in
                if submittingDecisionCallId != nil && viewModel.pendingDecisions?.callId != submittingDecisionCallId {
                    submittingDecisionCallId = nil
                }
                guard let newCallId = activePendingDecisions?.callId else {
                    showDecisionSheet = false
                    return
                }
                if !viewModel.anchorHasNewer && autoPresentedDecisionCallId != newCallId {
                    autoPresentedDecisionCallId = newCallId
                    isInputFocused = false
                    showDecisionSheet = true
                }
            }
            .task(id: "\(conversationId)|\(isArchived)") {
                if isArchived {
                    appState.pushManager.clearDeliveredNotifications(for: conversationId)
                    let loaded = await appState.loadHistoryAround(
                        conversation: conversationId, seq: initialJumpSeq ?? 0, before: 50, after: 50)
                    if loaded == nil {
                        // Offline fallback for archived sessions: hydrate from local cache or clear infinite skeleton.
                        await appState.hydrateArchivedFromCache(conversation: conversationId)
                    }
                    if let seq = initialJumpSeq {
                        await jumpToSeq(seq)
                    }
                    return
                }
                if let seq = initialJumpSeq {
                    appState.subscribe(conversation: conversationId)
                    await jumpToSeq(seq)
                } else {
                    viewModel.clearAnchorMode()
                    appState.subscribe(conversation: conversationId)
                }
                defer {
                    inChatJumpTask?.cancel()
                    appState.unsubscribe(conversation: conversationId)
                }
                // A glimpse (the launch's Gooko under a notification tapped at launch) leaves its notifications.
                try? await Task.sleep(for: .milliseconds(400))
                guard !Task.isCancelled else { return }
                appState.pushManager.clearDeliveredNotifications(for: conversationId)
                if conversationInfo?.unread == true {
                    appState.markRead(conversation: conversationId)
                }
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(3600))
                }
            }
            .task(
                id:
                    "\(conversationId)|\(appState.connectionStatus == .connected)|\(conversationInfo?.unread == true)|\(scenePhase == .active)"
            ) {
                guard scenePhase == .active, !isArchived, appState.connectionStatus == .connected,
                    conversationInfo?.unread == true
                else { return }
                appState.markRead(conversation: conversationId)
            }
            .task(id: "\(showInChatSearch)|\(inChatQuery)") {
                guard showInChatSearch else { return }
                let trimmed = inChatQuery.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !trimmed.isEmpty else {
                    inChatJumpTask?.cancel()
                    inChatMatches = []
                    inChatTotalMatches = 0
                    inChatMatchIndex = 0
                    inChatSearching = false
                    return
                }
                inChatSearching = true
                try? await Task.sleep(for: .milliseconds(160))
                guard !Task.isCancelled else { return }
                let result = await appState.search(
                    query: trimmed,
                    scope: "conversation",
                    conversationId: conversationId,
                    kinds: ["message"],
                    limit: 200
                )
                guard !Task.isCancelled else { return }
                inChatMatches = result.response.messages
                inChatTotalMatches = result.response.totalMessages ?? result.response.messages.count
                inChatMatchIndex = 0
                inChatSearching = false
                if let first = inChatMatches.first {
                    await jumpToSeq(first.seq)
                }
            }
            .sheet(item: $selectionText) { item in
                ChatTextSelectionSheet(text: item.text)
            }
            .sheet(item: $newTaskSeed) { seed in
                NewTaskSheet(appState: appState, seed: seed) { startedId, _ in
                    appState.pendingMentionConversationId = startedId
                }
            }
            .fullScreenCover(item: $queueEditor.previewPayload) { payload in
                QueueImagePreviewSheet(appState: appState, payload: payload)
            }
            .onChange(of: viewModel.queuedMessages) { _, newQueue in
                queueEditor.reconcile(
                    queue: newQueue, appState: appState, conversationId: conversationId, draftText: $draftText,
                    stagedAttachments: $stagedAttachments)
            }
            .onChange(of: isGenerating) { wasGenerating, nowGenerating in
                if wasGenerating && !nowGenerating && viewModel.loaded {
                    turnCompleteHapticTick += 1
                }
            }
            .onChange(of: viewModel.pendingSecretRequest?.id) { oldId, newId in
                if newId != nil && newId != oldId { attentionHapticTick += 1 }
            }
            .onChange(of: activePendingDecisions?.callId) { oldId, newId in
                if newId != nil && newId != oldId { attentionHapticTick += 1 }
            }
            .sensoryFeedback(.impact(flexibility: .soft), trigger: sendHapticTick)
            .sensoryFeedback(.warning, trigger: warningHapticTick)
            .sensoryFeedback(.error, trigger: errorHapticTick)
            .sensoryFeedback(.success, trigger: turnCompleteHapticTick)
            .sensoryFeedback(.impact(flexibility: .soft, intensity: 0.6), trigger: attentionHapticTick)
    }

    @ViewBuilder
    private var inChatSearchBar: some View {
        ChatInChatSearchBar(
            query: $inChatQuery,
            isFocused: $isSearchFieldFocused,
            isSearching: inChatSearching,
            matchCount: inChatMatches.count,
            totalMatches: inChatTotalMatches,
            matchIndex: inChatMatchIndex,
            onStepOlder: { stepInChatMatch(delta: 1) },
            onStepNewer: { stepInChatMatch(delta: -1) },
            onClose: toggleInChatSearch
        )
    }

    private func toggleInChatSearch() {
        isInputFocused = false
        showInChatSearch.toggle()
        isSearchFieldFocused = showInChatSearch
        guard !showInChatSearch else { return }
        inChatJumpTask?.cancel()
        inChatJumpTask = nil
        inChatQuery = ""
        inChatMatches = []
        inChatTotalMatches = 0
        inChatMatchIndex = 0
        inChatSearching = false
    }

    private func stepInChatMatch(delta: Int) {
        guard !inChatSearching, !inChatMatches.isEmpty else { return }
        UISelectionFeedbackGenerator().selectionChanged()
        inChatMatchIndex = (inChatMatchIndex + delta + inChatMatches.count) % inChatMatches.count
        let target = inChatMatches[inChatMatchIndex]
        inChatJumpTask?.cancel()
        inChatJumpTask = Task {
            await jumpToSeq(target.seq)
        }
    }

    private func jumpToSeq(_ seq: Int) async {
        guard seq > 0 else { return }
        let covered: Bool = {
            guard viewModel.loaded, let first = viewModel.earliestSeq, let last = viewModel.latestSeq else {
                return false
            }
            return seq >= first && seq <= last
        }()
        if !covered {
            _ = await appState.loadHistoryAround(conversation: conversationId, seq: seq, before: 35, after: 35)
        }
        guard !Task.isCancelled else { return }
        if let rowId = viewModel.displayItemId(containingSeq: seq) {
            jumpRowId = rowId
            jumpNonce += 1
        }
    }

    /// Asks for the next older page when the reader nears the top, and again after each page it shows or one that ended
    /// without a page. A page asked for offline or before the snapshot is kept by AppState until it can be answered
    /// (EarlierHistory), so nothing has to ask again for that; the local cache serves pages seen before, offline too.
    private func loadOlderHistoryIfNeeded() {
        guard viewModel.hasMoreHistory, !viewModel.loadingHistory else { return }
        appState.loadOlderHistory(for: conversationId)
    }

    private func sendErrorRow(_ message: String) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "exclamationmark.circle.fill")
                .font(GookoFont.secondary)
                .foregroundStyle(.orange)
            Text(message)
                .font(GookoFont.meta)
                .foregroundStyle(.primary)
            Spacer()
            if pendingRetryKey != nil,
                pendingRetryText == Self.sendSignature(draftText, stagedAttachments.compactMap(\.uploadedFile))
            {
                Button {
                    Task { await performSend(mode: isGenerating ? .followUp : .prompt) }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "arrow.clockwise")
                            .font(GookoFont.badgeSemibold)
                        Text(L10n.t("common.retry"))
                            .font(GookoFont.badgeSemibold)
                    }
                    .foregroundStyle(.primary)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(Color(.tertiarySystemFill), in: Capsule())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .glassEffect(.regular, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    private var interruptedBanner: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Label(L10n.t("chat.undeliveredSteer"), systemImage: "exclamationmark.circle")
                    .font(GookoFont.metaSemibold)
                    .foregroundStyle(.orange)
                Spacer()
                Button(L10n.t("common.dismiss")) {
                    appState.dismissInterrupted(conversation: conversationId)
                }
                .font(GookoFont.metaMedium)
            }
            ForEach(viewModel.interrupted, id: \.self) { msg in
                Text(msg)
                    .font(GookoFont.meta)
                    .foregroundStyle(.secondary)
                    .lineLimit(3)
            }
        }
        .padding(12)
        .background(Color.orange.opacity(0.08), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    // MARK: - Actions

    private enum SendMode { case prompt, followUp }

    private func performSend(mode: SendMode) async {
        let rawDraft = draftText
        let trimmed = rawDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        let readyItems = stagedAttachments.filter { $0.uploadedFile != nil }
        let files = readyItems.compactMap(\.uploadedFile)
        let submittedIds = Set(readyItems.map(\.id))
        guard !trimmed.isEmpty || !files.isEmpty else { return }

        // A retry reuses the key of the attempt that may have arrived, only for that same message (text and files).
        let signature = Self.sendSignature(rawDraft, files)
        let retryKey = pendingRetryText == signature ? pendingRetryKey : nil
        let key = retryKey ?? UUID().uuidString
        // Shown in the conversation at once when it will start a turn there: not mid-turn or behind one still on its way
        // (it queues: the host shows it in the dock), not a "/" command (it may never become a message), not a retry
        // (the first attempt may already be there). While the conversation compacts it is drawn waiting.
        let showsAtOnce =
            mode == .prompt && retryKey == nil && !isGenerating && viewModel.outgoing.isEmpty
            && viewModel.handoff.isEmpty && !viewModel.anchorHasNewer && !trimmed.hasPrefix("/")
        if viewModel.anchorHasNewer {
            appState.exitAnchorMode(conversation: conversationId)
        }
        isInputFocused = false
        isSending = true
        sendError = nil
        defer { isSending = false }
        // The message leaves the composer at once (a failed send puts it back): the composer, the keyboard and the list
        // move together now instead of again after the round trip. A failure puts it back through the draft store, so it
        // is there even if the chat was left meanwhile.
        if showsAtOnce { viewModel.addSending(key: key, text: trimmed, files: files) }
        sendHapticTick += 1
        let store = appState.draftStore
        let conversationId = conversationId
        draftText = ""
        stagedAttachments.removeAll { submittedIds.contains($0.id) }
        scrollToBottomTick += 1
        let putBack = {
            viewModel.removeSending(key: key)
            // Whatever was typed meanwhile stays; the failed message comes back only into an empty composer.
            if store.text(for: conversationId).isEmpty || store.text(for: conversationId) == rawDraft {
                store.setText(rawDraft, for: conversationId)
                if draftText.isEmpty { draftText = rawDraft }
            }
            let current = store.attachments(for: conversationId)
            let missing = readyItems.filter { item in !current.contains { $0.id == item.id } }
            let room = ChatComposerBar.maxAttachments - current.count
            if !missing.isEmpty, room > 0 {
                store.setAttachments(Array(missing.prefix(room)) + current, for: conversationId)
            }
            stagedAttachments = store.attachments(for: conversationId)
        }

        let optFileIds: [FileInputSpec]? =
            files.isEmpty ? nil : files.map { FileInputSpec(id: $0.id, name: $0.name) }
        let cmd: Command =
            switch mode {
            case .prompt: .prompt(message: trimmed, fileIds: optFileIds)
            case .followUp: .followUp(message: trimmed, fileIds: optFileIds)
            }

        let result = await appState.sendCommand(conversation: conversationId, command: cmd, key: key)
        switch result {
        case .accepted, .duplicate:
            store.clearSubmitted(for: conversationId, expectedText: rawDraft, submittedAttachmentIds: submittedIds)
            stagedAttachments = store.attachments(for: conversationId)
            pendingRetryKey = nil
            pendingRetryText = nil
            // Accepted without becoming a message (an extension handled it): don't leave it drawn.
            if showsAtOnce {
                Task { [viewModel] in
                    try? await Task.sleep(for: .seconds(8))
                    viewModel.removeSending(key: key)
                }
            }
        case .failed(let reason):
            putBack()
            pendingRetryKey = nil
            pendingRetryText = nil
            sendError = reason
            errorHapticTick += 1
        case .notSent(let reason):
            putBack()
            // Nothing new reached the host; keep a key an earlier attempt may have used.
            sendError = reason
            errorHapticTick += 1
        case .unknown(let reason):
            putBack()
            pendingRetryKey = key
            pendingRetryText = signature
            sendError = reason
            errorHapticTick += 1
        }
    }

    private func sendQuickPrompt(_ prompt: String) async {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !isSending else { return }
        isSending = true
        sendError = nil
        defer { isSending = false }
        let key = UUID().uuidString
        viewModel.addSending(key: key, text: trimmed, files: [])
        scrollToBottomTick += 1
        let result = await appState.sendCommand(
            conversation: conversationId, command: .prompt(message: trimmed, fileIds: nil), key: key)
        switch result {
        case .accepted, .duplicate:
            sendHapticTick += 1
            Task { [viewModel] in
                try? await Task.sleep(for: .seconds(8)); viewModel.removeSending(key: key)
            }
        case .failed(let reason), .notSent(let reason), .unknown(let reason):
            viewModel.removeSending(key: key)
            sendError = reason
            errorHapticTick += 1
        }
    }

    private static func sendSignature(_ text: String, _ files: [FileObject]) -> String {
        ([text] + files.map { "\($0.id):\($0.name)" }).joined(separator: "\u{0}")
    }

    /// "继续" after a failed turn, sent without touching whatever the user is typing in the composer.
    private func sendContinue() async {
        guard !isSendingContinue else { return }
        if viewModel.anchorHasNewer {
            appState.exitAnchorMode(conversation: conversationId)
        }
        isSendingContinue = true
        defer { isSendingContinue = false }
        sendError = nil
        let key = continueRetryKey ?? UUID().uuidString
        let result = await appState.sendCommand(
            conversation: conversationId, command: .prompt(message: L10n.t("common.continue")), key: key)
        switch result {
        case .accepted, .duplicate:
            continueRetryKey = nil
            sendHapticTick += 1
            scrollToBottomTick += 1
        case .failed(let reason):
            continueRetryKey = nil
            sendError = reason
            errorHapticTick += 1
        case .notSent(let reason):
            // Keep the key: if an earlier attempt may have run, a fresh key next time could run “继续” twice.
            sendError = reason
            errorHapticTick += 1
        case .unknown(let reason):
            continueRetryKey = key
            sendError = reason
            errorHapticTick += 1
        }
    }

    /// Sends structured answers, or starts the update an update card asks for (nil); returns the error for the sheet.
    private func submitDecisionAnswer(request: String, answers: [AnsweredItem]?) async -> String? {
        if viewModel.anchorHasNewer { appState.exitAnchorMode(conversation: conversationId) }
        (isSending, inFlightDecisionCallId, sendError) = (true, request, nil)
        defer { (inFlightDecisionCallId, isSending) = (nil, false) }
        let result = await appState.answerDecision(conversation: conversationId, request: request, answers: answers)
        switch result {
        case .accepted, .duplicate:
            submittingDecisionCallId = request
            sendHapticTick += 1
            return nil
        case .failed(let reason), .notSent(let reason), .unknown(let reason):
            errorHapticTick += 1
            if !showDecisionSheet { sendError = reason }
            return reason
        }
    }

    private func performAbort() async {
        warningHapticTick += 1
        let key = UUID().uuidString
        let result = await appState.sendCommand(conversation: conversationId, command: .abort, key: key)
        // What was still waiting went with the run: back into the input, not lost.
        queueEditor.restoreStopped(
            appState.takeDropped(byStop: key), appState: appState, conversationId: conversationId,
            draftText: $draftText, stagedAttachments: $stagedAttachments
        )
        if case .failed(let reason) = result {
            sendError = L10n.t("error.abortFailed", reason)
            errorHapticTick += 1
        } else if case .notSent(let reason) = result {
            sendError = L10n.t("error.abortFailed", reason)
            errorHapticTick += 1
        }
    }
}
