import SwiftUI

private struct ChangedFileSummary: Identifiable, Equatable {
    var id: String { path }
    let status: String
    let path: String
    let added: Int
    let removed: Int
    let binary: Bool
}

/// Mobile-first Session overview: calm workspace metadata, compact PR summary card, changed files,
/// 1-tap PR merge confirmation, and safe archive confirmation.
public struct SessionDetailSheet: View {
    let appState: AppState
    let conversation: ConversationInfo
    let onSendPrompt: ((String) -> Void)?
    let onArchived: () -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var info: JSONValue?
    @State private var changedFiles: [ChangedFileSummary] = []
    @State private var diffTotalAdded = 0
    @State private var diffTotalRemoved = 0
    @State private var loadingInfo = true
    @State private var loadingDiff = true
    @State private var actionBusy = false
    @State private var errorMessage: String?
    /// Bridges the switch while the request runs; then `session_info` is the truth again.
    @State private var prFollow: Bool?
    @State private var prFollowBusy = false

    @State private var pendingMergeMethod: String?
    @State private var showArchiveSheet = false
    @State private var archivePreview: JSONValue?
    @State private var archivePreviewFailed = false
    @State private var deleteLocalBranch = false
    @State private var successHapticTick = 0

    public init(
        appState: AppState, conversation: ConversationInfo, onSendPrompt: ((String) -> Void)? = nil,
        onArchived: @escaping () -> Void
    ) {
        self.appState = appState
        self.conversation = conversation
        self.onSendPrompt = onSendPrompt
        self.onArchived = onArchived
    }

    public var body: some View {
        NavigationStack {
            List {
                nextActionSection
                workspaceSection

                if conversation.setup == "failed" {
                    Section {
                        Button(L10n.t("session.detail.retrySetup")) {
                            Task { await runSetupAction("retry") }
                        }
                        .font(GookoFont.body)
                        Button(L10n.t("session.detail.skipSetup")) {
                            Task { await runSetupAction("skip") }
                        }
                        .font(GookoFont.body)
                    } header: {
                        sectionHeader(L10n.t("session.detail.setupFailedHeader"))
                    }
                }

                pullRequestSection

                if conversation.setup == "ready" {
                    diffSection
                }

                if let errorMessage {
                    Section {
                        Text(errorMessage)
                            .font(GookoFont.meta)
                            .foregroundStyle(.red)
                    }
                }

                Section {
                    // A task this session is on lets go of it; finishing the task is its own act, on the task.
                    Button(L10n.t("session.detail.archiveButton"), role: .destructive) {
                        Task { await prepareArchive() }
                    }
                    .font(GookoFont.body)
                    .disabled(actionBusy || conversation.isBusy)
                } footer: {
                    if conversation.isBusy {
                        Text(L10n.t("tasks.stopFirst"))
                            .font(GookoFont.meta)
                    }
                }
            }
            .listStyle(.insetGrouped)
            .animation(.easeOut(duration: 0.18), value: loadingInfo)
            .animation(.easeOut(duration: 0.18), value: loadingDiff)
            .refreshable {
                await loadOverview()
            }
            .navigationTitle(L10n.t(openTask == nil ? "session.detail.title" : "tasks.cardTitle"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(L10n.t("common.done")) { dismiss() }
                }
            }
            .task {
                await loadOverview()
            }
            .confirmationDialog(
                L10n.t("session.detail.mergeConfirmTitle"),
                isPresented: Binding(
                    get: { pendingMergeMethod != nil },
                    set: { if !$0 { pendingMergeMethod = nil } }
                ),
                titleVisibility: .visible
            ) {
                if let method = pendingMergeMethod {
                    Button(L10n.t("session.detail.mergeDeleteBranch", Self.mergeMethodLabel(method))) {
                        pendingMergeMethod = nil
                        Task { await mergePR(method: method, deleteRemoteBranch: true) }
                    }
                    Button(L10n.t("session.detail.mergeKeepBranch", Self.mergeMethodLabel(method))) {
                        pendingMergeMethod = nil
                        Task { await mergePR(method: method, deleteRemoteBranch: false) }
                    }
                }
                Button(L10n.t("common.cancel"), role: .cancel) { pendingMergeMethod = nil }
            }
            .sheet(isPresented: $showArchiveSheet) {
                archiveSheet
            }
            .sensoryFeedback(.success, trigger: successHapticTick)
        }
    }

    // MARK: - Sections

    @ViewBuilder
    private var nextActionSection: some View {
        if let action = SessionNextAction.resolve(conversation: conversation, info: info) {
            Section {
                switch action {
                case .archiveMerged:
                    Button {
                        Task { await prepareArchive() }
                    } label: {
                        Label(L10n.t("session.next.archiveMerged"), systemImage: "archivebox")
                            .font(GookoFont.bodyMedium)
                    }
                    .disabled(actionBusy)
                case .sendPrompt(let title, let symbol, let prompt):
                    if let onSendPrompt {
                        Button {
                            dismiss()
                            onSendPrompt(prompt)
                        } label: {
                            Label(title, systemImage: symbol)
                                .font(GookoFont.bodyMedium)
                        }
                        .disabled(actionBusy)
                    }
                }
            } header: {
                sectionHeader(L10n.t("session.next.header"))
            }
        }
    }

    private func sectionHeader(_ title: String) -> some View {
        gookoSectionHeader(title)
    }

    private func infoRow<Value: View>(_ label: String, @ViewBuilder value: () -> Value) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(label)
                .font(GookoFont.body)
                .foregroundStyle(.primary)
            Spacer(minLength: 8)
            value()
        }
    }

    @ViewBuilder
    private var workspaceSection: some View {
        let branch = info?["branch"]?.stringValue ?? conversation.branch
        let base = info?["base"]?.stringValue
        let setupErr = info?["error"]?.stringValue ?? conversation.error
        let showSetup = conversation.setup != "ready"

        if branch != nil || base != nil || showSetup || (loadingInfo && info == nil) {
            Section {
                if let branch, !branch.isEmpty {
                    infoRow(L10n.t("session.detail.branch")) {
                        Text(branch)
                            .font(GookoFont.secondaryMono)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .textSelection(.enabled)
                    }
                }
                if let base, !base.isEmpty {
                    infoRow(L10n.t("session.detail.base")) {
                        Text(base)
                            .font(GookoFont.secondaryMono)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                } else if loadingInfo && info == nil {
                    infoRow(L10n.t("session.detail.base")) {
                        SkeletonBar(width: 84, height: 13)
                    }
                }
                if showSetup {
                    infoRow(L10n.t("session.detail.env")) {
                        Text(localizedSetupStatus(conversation.setup))
                            .font(GookoFont.secondary)
                            .foregroundStyle(conversation.setup == "failed" ? .red : .secondary)
                    }
                }
                if let setupErr, !setupErr.isEmpty {
                    Text(setupErr)
                        .font(GookoFont.meta)
                        .foregroundStyle(.red)
                }
            } header: {
                sectionHeader(L10n.t("session.detail.workspaceHeader"))
            }
        }
    }

    @ViewBuilder
    private var pullRequestSection: some View {
        if let pr = info?["git"]?["pr"], let prNumber = pr["number"]?.intValue {
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    if let title = pr["title"]?.stringValue, !title.isEmpty {
                        Text(title)
                            .font(GookoFont.bodySemibold)
                            .foregroundStyle(.primary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    prMetadataStrip(pr)
                }
                .padding(.vertical, 2)

                if let urlString = pr["url"]?.stringValue ?? conversation.pr?.url,
                    let prURL = URL(string: urlString)
                {
                    Link(destination: prURL) {
                        HStack(spacing: 8) {
                            Text(L10n.t("session.detail.viewOnGitHub"))
                                .font(GookoFont.body)
                                .foregroundStyle(.primary)
                            Spacer()
                            Image(systemName: "arrow.up.right")
                                .font(GookoFont.metaSemibold)
                                .foregroundStyle(.tertiary)
                        }
                    }
                }

                if pr["state"]?.stringValue == "OPEN" {
                    Toggle(
                        isOn: Binding(
                            get: { prFollow ?? info?["prFollow"]?.boolValue ?? false },
                            set: { on in Task { await setPrFollow(on) } })
                    ) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(L10n.t("session.detail.autoFollowUp"))
                                .font(GookoFont.body)
                            Text(L10n.t("session.detail.autoFollowUpDesc"))
                                .font(GookoFont.meta)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .disabled(actionBusy || prFollowBusy)

                    HStack(spacing: 12) {
                        Button {
                            pendingMergeMethod = "squash"
                        } label: {
                            HStack(spacing: 7) {
                                Image(systemName: "arrow.triangle.merge")
                                    .font(GookoFont.secondaryMedium)
                                Text(L10n.t("session.detail.squashMerge"))
                                    .font(GookoFont.body)
                            }
                        }
                        // Two controls in one list row: each takes only its own taps.
                        .buttonStyle(.borderless)
                        .disabled(actionBusy)

                        Spacer()

                        Menu {
                            ForEach(["squash", "merge", "rebase"], id: \.self) { method in
                                Button(Self.mergeMethodLabel(method)) { pendingMergeMethod = method }
                            }
                        } label: {
                            Text(L10n.t("session.detail.otherMethods"))
                                .font(GookoFont.metaMedium)
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 11)
                                .frame(minHeight: GookoButton.pillMinHeight)
                                .background(Color(.tertiarySystemFill), in: Capsule())
                                .frame(minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.borderless)
                        .padding(.vertical, -7)
                        .disabled(actionBusy)
                    }
                }
            } header: {
                sectionHeader(L10n.t("session.detail.prHeader", String(prNumber)))
            }
        } else if let summaryPR = conversation.pr, let prURL = URL(string: summaryPR.url) {
            Section {
                if loadingInfo && info == nil {
                    VStack(alignment: .leading, spacing: 10) {
                        SkeletonBar(width: 240, height: 14)
                        HStack(spacing: 10) {
                            SkeletonBar(width: 52, height: 12)
                            SkeletonBar(width: 48, height: 12)
                            SkeletonBar(width: 64, height: 12)
                        }
                    }
                    .padding(.vertical, 3)
                }
                Link(destination: prURL) {
                    HStack(spacing: 8) {
                        Text(L10n.t("session.detail.viewOnGitHub"))
                            .font(GookoFont.body)
                            .foregroundStyle(.primary)
                        Spacer()
                        Image(systemName: "arrow.up.right")
                            .font(GookoFont.metaSemibold)
                            .foregroundStyle(.tertiary)
                    }
                }
            } header: {
                sectionHeader(L10n.t("session.detail.prHeader", String(summaryPR.number)))
            }
        }
    }

    /// Single compact horizontal status strip under the PR title (state · mergeability · CI counts).
    /// Uses plain `Image` + `Text` instead of `Label` so `List` never injects extra label-column spacing or breaks separators.
    @ViewBuilder
    private func prMetadataStrip(_ pr: JSONValue) -> some View {
        let stateRaw = pr["state"]?.stringValue
        let draft = pr["draft"]?.boolValue == true
        let mergeable = pr["mergeable"]?.stringValue
        let checks = pr["checks"]
        let passed = checks?["passed"]?.intValue ?? 0
        let failed = checks?["failed"]?.intValue ?? 0
        let pending = checks?["pending"]?.intValue ?? 0

        HStack(spacing: 10) {
            HStack(spacing: 5) {
                Circle()
                    .fill(prStateColor(stateRaw, draft: draft))
                    .frame(width: 7, height: 7)
                Text(localizedPRState(stateRaw, draft: draft))
                    .foregroundStyle(.secondary)
            }

            if let mergeable, stateRaw?.uppercased() == "OPEN" {
                Text(localizedMergeable(mergeable))
                    .foregroundStyle(mergeableColor(mergeable))
            }

            if passed > 0 || failed > 0 || pending > 0 {
                HStack(spacing: 8) {
                    if passed > 0 {
                        HStack(spacing: 3) {
                            Image(systemName: "checkmark.circle.fill")
                            Text(String(passed))
                        }
                        .foregroundStyle(.green)
                    }
                    if failed > 0 {
                        HStack(spacing: 3) {
                            Image(systemName: "xmark.circle.fill")
                            Text(String(failed))
                        }
                        .foregroundStyle(.red)
                    }
                    if pending > 0 {
                        HStack(spacing: 3) {
                            Image(systemName: "clock.fill")
                            Text(String(pending))
                        }
                        .foregroundStyle(.orange)
                    }
                }
            }
        }
        .font(GookoFont.metaDigitsMedium)
    }

    private var diffSection: some View {
        Section {
            if loadingDiff && changedFiles.isEmpty {
                ForEach(0..<3, id: \.self) { index in
                    HStack(spacing: 10) {
                        SkeletonBar(width: 14, height: 14, radius: 4)
                        SkeletonBar(width: [176, 134, 158][index], height: 13)
                        Spacer(minLength: 6)
                        SkeletonBar(width: 44, height: 12)
                    }
                    .padding(.vertical, 2)
                }
            } else if changedFiles.isEmpty {
                Text(L10n.t("session.detail.cleanWorkspace"))
                    .font(GookoFont.secondary)
                    .foregroundStyle(.secondary)
            } else {
                ForEach(changedFiles.prefix(20)) { file in
                    HStack(spacing: 8) {
                        Text(file.status)
                            .font(GookoFont.metaMonoSemibold)
                            .foregroundStyle(fileStatusColor(file.status))
                            .frame(width: 14)
                        Text(file.path)
                            .font(GookoFont.secondaryMono)
                            .foregroundStyle(.primary)
                            .lineLimit(1)
                            .truncationMode(.head)
                        Spacer(minLength: 6)
                        if file.binary {
                            Text("BIN")
                                .font(GookoFont.metaMono)
                                .foregroundStyle(.secondary)
                        } else {
                            HStack(spacing: 4) {
                                if file.added > 0 {
                                    Text("+\(file.added)").foregroundStyle(.green)
                                }
                                if file.removed > 0 {
                                    Text("-\(file.removed)").foregroundStyle(.red)
                                }
                            }
                            .font(GookoFont.metaDigits)
                        }
                    }
                }
                if changedFiles.count > 20 {
                    Text(L10n.plural("session.detail.moreFiles", count: changedFiles.count - 20))
                        .font(GookoFont.meta)
                        .foregroundStyle(.secondary)
                }
            }
        } header: {
            sectionHeader(diffSectionHeader)
        }
    }

    private var diffSectionHeader: String {
        if changedFiles.isEmpty {
            return L10n.t("session.detail.uncommitted")
        }
        return L10n.plural(
            "session.detail.uncommittedSummary", count: changedFiles.count, diffTotalAdded, diffTotalRemoved)
    }

    private var archiveSheet: some View {
        SessionArchiveSheet(
            archivePreview: archivePreview,
            previewFailed: archivePreviewFailed,
            deleteLocalBranch: $deleteLocalBranch,
            localizedPRState: { localizedPRState($0, draft: false) },
            onCancel: { showArchiveSheet = false },
            onConfirm: {
                showArchiveSheet = false
                Task { await executeArchive() }
            }
        )
    }

    // MARK: - Requests

    private func loadOverview() async {
        loadingInfo = true
        loadingDiff = conversation.setup == "ready"
        errorMessage = nil

        async let infoLoad: Void = loadSessionInfo()
        async let diffLoad: Void = loadSessionDiff()
        _ = await (infoLoad, diffLoad)
    }

    private func setPrFollow(_ enabled: Bool) async {
        prFollowBusy = true
        defer { prFollowBusy = false }
        prFollow = enabled
        do {
            let res = try await appState.request(
                method: "session_pr_follow",
                params: ["conversation": .string(conversation.id), "enabled": .bool(enabled)],
                timeout: .seconds(15)
            )
            // The server's answer stands until the next `session_info` says otherwise.
            prFollow = res?["prFollow"]?.boolValue ?? enabled
        } catch {
            prFollow = nil
            errorMessage = error.localizedDescription
        }
    }

    private func loadSessionInfo() async {
        defer { loadingInfo = false }
        do {
            info = try await appState.request(
                method: "session_info",
                params: ["conversation": .string(conversation.id)],
                timeout: .seconds(25)
            )
            prFollow = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func loadSessionDiff() async {
        guard conversation.setup == "ready" else {
            loadingDiff = false
            return
        }
        defer { loadingDiff = false }
        do {
            let diff = try await appState.request(
                method: "session_diff",
                params: [
                    "conversation": .string(conversation.id),
                    "scope": .string("working"),
                ],
                timeout: .seconds(25)
            )
            diffTotalAdded = diff?["totalAdded"]?.intValue ?? 0
            diffTotalRemoved = diff?["totalRemoved"]?.intValue ?? 0
            changedFiles = (diff?["files"]?.arrayValue ?? []).compactMap { item in
                guard let path = item["path"]?.stringValue else { return nil }
                return ChangedFileSummary(
                    status: item["status"]?.stringValue ?? "M",
                    path: path,
                    added: item["added"]?.intValue ?? 0,
                    removed: item["removed"]?.intValue ?? 0,
                    binary: item["binary"]?.boolValue == true
                )
            }
        } catch {
            if errorMessage == nil {
                errorMessage = error.localizedDescription
            }
        }
    }

    private func runSetupAction(_ action: String) async {
        actionBusy = true
        errorMessage = nil
        defer { actionBusy = false }
        do {
            _ = try await appState.request(
                method: "session_setup_action",
                params: ["conversation": .string(conversation.id), "action": .string(action)]
            )
            await loadOverview()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    /// GitHub's merge methods, as GitHub names them in the reader's language.
    static func mergeMethodLabel(_ method: String) -> String {
        switch method {
        case "squash": L10n.t("session.detail.method.squash")
        case "merge": L10n.t("session.detail.method.merge")
        case "rebase": L10n.t("session.detail.method.rebase")
        default: method
        }
    }

    private func mergePR(method: String, deleteRemoteBranch: Bool) async {
        actionBusy = true
        errorMessage = nil
        defer { actionBusy = false }
        do {
            _ = try await appState.request(
                method: "session_merge_pr",
                params: [
                    "conversation": .string(conversation.id),
                    "method": .string(method),
                    "deleteBranch": .bool(deleteRemoteBranch),
                ],
                timeout: .seconds(60)
            )
            successHapticTick += 1
            await loadOverview()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    /// The task this session works on, while it is not finished.
    private var openTask: TaskInfo? {
        appState.tasks.first { $0.sessionId == conversation.id && !$0.isDone }
    }

    private func prepareArchive() async {
        guard !conversation.isBusy else { return }
        actionBusy = true
        errorMessage = nil
        archivePreview = nil
        archivePreviewFailed = false
        defer { actionBusy = false }
        do {
            archivePreview = try await appState.request(
                method: "session_archive_preview",
                params: ["conversation": .string(conversation.id)],
                timeout: .seconds(25)
            )
            // The branch of a merged pull request goes with it unless unticked, as on the desktop.
            deleteLocalBranch =
                archivePreview?["prState"]?.stringValue == "MERGED"
                && archivePreview?["canDeleteBranch"]?.boolValue == true
        } catch {
            // Still present the sheet so the person can archive even if the preview fails.
            archivePreviewFailed = true
            deleteLocalBranch = false
        }
        showArchiveSheet = true
    }

    private func executeArchive() async {
        actionBusy = true
        errorMessage = nil
        defer { actionBusy = false }
        do {
            try await appState.archive(session: conversation.id, deleteBranch: deleteLocalBranch)
            appState.draftStore.clear(for: conversation.id, syncCloud: false)
            successHapticTick += 1
            dismiss()
            onArchived()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    // MARK: - Formatting

    private func localizedSetupStatus(_ raw: String) -> String {
        switch raw {
        case "ready": L10n.t("session.setup.ready")
        case "preparing": L10n.t("session.setup.preparing")
        case "failed": L10n.t("session.setup.failed")
        case "archived": L10n.t("session.setup.archived")
        default: raw
        }
    }

    private func localizedPRState(_ raw: String?, draft: Bool) -> String {
        if draft { return L10n.t("pr.state.draft") }
        switch raw?.uppercased() {
        case "OPEN": return L10n.t("pr.state.open")
        case "MERGED": return L10n.t("pr.state.merged")
        case "CLOSED": return L10n.t("pr.state.closed")
        default: return raw ?? "-"
        }
    }

    private func prStateColor(_ raw: String?, draft: Bool) -> Color {
        if draft { return .secondary }
        switch raw?.uppercased() {
        case "OPEN": return .green
        case "MERGED": return .purple
        case "CLOSED": return .secondary
        default: return .secondary
        }
    }

    private func localizedMergeable(_ raw: String) -> String {
        switch raw.uppercased() {
        case "MERGEABLE": L10n.t("pr.mergeable.ready")
        case "CONFLICTING": L10n.t("pr.mergeable.conflicting")
        case "UNKNOWN": L10n.t("pr.mergeable.checking")
        default: raw
        }
    }

    private func mergeableColor(_ raw: String) -> Color {
        switch raw.uppercased() {
        case "MERGEABLE": .green
        case "CONFLICTING": .red
        default: .secondary
        }
    }

    private func fileStatusColor(_ status: String) -> Color {
        switch status {
        case "A", "?": .green
        case "D": .red
        default: .orange
        }
    }
}

/// Calm breathing placeholder bar shared by inline loading skeletons across iOS views.
struct SkeletonBar: View {
    var width: CGFloat? = nil
    var height: CGFloat = 12
    var radius: CGFloat = 6

    @State private var dim = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        RoundedRectangle(cornerRadius: radius, style: .continuous)
            .fill(Color.primary.opacity(0.09))
            .frame(width: width, height: height)
            .opacity(dim ? 0.42 : 1.0)
            .onAppear {
                // Reduce Motion: a still shape instead of one that breathes.
                guard !reduceMotion else { return }
                withAnimation(.easeInOut(duration: 1.05).repeatForever(autoreverses: true)) {
                    dim = true
                }
            }
            .accessibilityHidden(true)
    }
}
