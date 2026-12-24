import SwiftUI
import UIKit

/// The share sheet's page: every assistant, one tap each.
struct ShareView: View {
    let model: ShareModel
    let onCancel: () -> Void

    var body: some View {
        NavigationStack {
            content
                .navigationTitle(L10n.t("share.title"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    if case .saved = model.phase {
                        ToolbarItem(placement: .confirmationAction) {
                            // Ink, as the app's own buttons: an extension does not get the app's accent.
                            Button(L10n.t("common.done")) { model.finish() }
                                .tint(Color(uiColor: .label))
                                .foregroundStyle(Color(uiColor: .systemBackground))
                        }
                    } else {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(L10n.t("common.cancel"), action: onCancel)
                        }
                    }
                }
        }
    }

    @ViewBuilder
    private var content: some View {
        switch model.phase {
        case .saved(let name):
            ContentUnavailableView(
                L10n.t("share.saved", name), systemImage: "checkmark.circle",
                description: Text(L10n.t("share.savedHint")))
        case .failed:
            ContentUnavailableView(L10n.t("share.failed"), systemImage: "exclamationmark.circle")
        case .choosing where model.assistants.isEmpty:
            ContentUnavailableView(
                L10n.t("share.noAssistants"), systemImage: "bubble.left.and.bubble.right",
                description: Text(L10n.t("share.noAssistantsHint")))
        case .choosing:
            assistantList
        }
    }

    private var assistantList: some View {
        List {
            Section {
                ForEach(model.assistants) { assistant in
                    Button {
                        model.choose(assistant)
                    } label: {
                        row(assistant)
                    }
                    .foregroundStyle(.primary)
                }
            } footer: {
                VStack(alignment: .leading, spacing: 6) {
                    if model.unreadable > 0 {
                        Text(L10n.plural("share.unreadable", count: model.unreadable))
                            .foregroundStyle(.primary)
                    }
                    Text(L10n.t("share.hint"))
                }
                .font(GookoFont.meta)
            }
        }
        .disabled(model.chosen != nil)
    }

    private func row(_ assistant: SharedAssistant) -> some View {
        HStack(spacing: 12) {
            avatar(assistant)
            Text(assistant.name)
                .font(GookoFont.body)
                .lineLimit(1)
            Spacer(minLength: 8)
            if model.chosen == assistant.id {
                ProgressView()
            }
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }

    private func avatar(_ assistant: SharedAssistant) -> some View {
        Color.clear
            .frame(width: 40, height: 40)
            .overlay {
                if let image = UIImage(data: assistant.avatar) {
                    Image(uiImage: image).resizable().scaledToFill().allowsHitTesting(false)
                }
            }
            .clipShape(Circle())
            .accessibilityHidden(true)
    }
}
