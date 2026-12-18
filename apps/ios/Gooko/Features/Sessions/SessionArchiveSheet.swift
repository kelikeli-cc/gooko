import SwiftUI

/// Confirmation sheet presented from `SessionDetailSheet` before archiving a session (also "Clean up session" on a
/// finished task): what it would stop or leave behind.
struct SessionArchiveSheet: View {
    let archivePreview: JSONValue?
    let previewFailed: Bool
    @Binding var deleteLocalBranch: Bool
    let localizedPRState: (String) -> String
    let onCancel: () -> Void
    let onConfirm: () -> Void

    var body: some View {
        NavigationStack {
            List {
                Section {
                    if previewFailed {
                        Text(L10n.t("session.detail.archiveCheckFailed"))
                            .font(GookoFont.meta)
                            .foregroundStyle(.orange)
                    } else {
                        let dirty = archivePreview?["dirty"]?.intValue ?? 0
                        let uncleanWorktree =
                            archivePreview?["worktrees"]?.arrayValue?.contains { $0["clean"]?.boolValue == false }
                            ?? false
                        let runningProcs = archivePreview?["runningProcesses"]?.intValue ?? 0
                        HStack {
                            Text(L10n.t("session.detail.archiveDirtyFiles"))
                                .font(GookoFont.body)
                            Spacer()
                            Text(String(dirty))
                                .font(GookoFont.secondaryDigits)
                                .foregroundStyle(.secondary)
                        }
                        HStack {
                            Text(L10n.t("session.detail.archiveRunningProcs"))
                                .font(GookoFont.body)
                            Spacer()
                            Text(String(runningProcs))
                                .font(GookoFont.secondaryDigits)
                                .foregroundStyle(.secondary)
                        }
                        if let prState = archivePreview?["prState"]?.stringValue {
                            HStack {
                                Text(L10n.t("session.detail.archivePrState"))
                                    .font(GookoFont.body)
                                Spacer()
                                Text(localizedPRState(prState))
                                    .font(GookoFont.secondary)
                                    .foregroundStyle(.secondary)
                            }
                        }
                        if dirty > 0 || uncleanWorktree {
                            Text(L10n.t("session.detail.archiveDirtyWarning"))
                                .font(GookoFont.meta)
                                .foregroundStyle(.orange)
                        }
                        if archivePreview?["canDeleteBranch"]?.boolValue == true {
                            Toggle(L10n.t("session.detail.deleteLocalBranch"), isOn: $deleteLocalBranch)
                                .font(GookoFont.body)
                        }
                    }
                } header: {
                    gookoSectionHeader(L10n.t("session.detail.archiveCheckHeader"))
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle(L10n.t("session.detail.archiveTitle"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.t("common.cancel"), action: onCancel)
                }
            }
            .safeAreaInset(edge: .bottom) {
                Button(role: .destructive, action: onConfirm) {
                    Text(L10n.t("session.detail.archiveConfirm"))
                        .font(GookoFont.secondarySemibold)
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity)
                        .frame(minHeight: GookoButton.sheetMinHeight)
                        .contentShape(Capsule())
                }
                .buttonStyle(.glassProminent)
                .tint(.red)
                .padding(.horizontal, 20)
                .padding(.bottom, 12)
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }
}
