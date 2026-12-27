import SwiftUI

/// In the composer's place while messages are chosen: how many, and what to do with their image.
struct ChatShareBar: View {
    let session: ChatShareSession

    var body: some View {
        // One row; where larger text or a longer language does not fit, the count goes above the buttons, and then the
        // buttons above each other. No label is ever cut.
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) {
                count
                Spacer(minLength: 8)
                button(.save)
                button(.share)
            }
            VStack(spacing: 10) {
                count
                HStack(spacing: 8) {
                    button(.save, wide: true)
                    button(.share, wide: true)
                }
            }
            VStack(spacing: 10) {
                count
                button(.save, wide: true)
                button(.share, wide: true)
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 10)
        .padding(.bottom, 8)
        .frame(maxWidth: .infinity)
        .background {
            Color(uiColor: ChatPalette.canvasBackground)
                .overlay(alignment: .top) { Divider() }
                .ignoresSafeArea(edges: .bottom)
        }
    }

    private var count: some View {
        Text(L10n.plural("chat.share.count", count: session.chosen.count))
            .font(GookoFont.secondaryDigits)
            .foregroundStyle(.secondary)
            .fixedSize()
    }

    private func button(_ action: ChatShareSession.Action, wide: Bool = false) -> some View {
        ChatShareButton(
            title: L10n.t(action == .save ? "chat.share.save" : "chat.share.share"), isMain: action == .share,
            isRunning: session.running == action, wide: wide
        ) { session.run(action) }
        .disabled(session.chosen.isEmpty || session.running != nil)
    }
}

/// The bar instead of the composer and what is docked over it.
struct ChatShareBarInPlace: ViewModifier {
    let session: ChatShareSession?

    func body(content: Content) -> some View {
        if let session { ChatShareBar(session: session) } else { content }
    }
}

/// What to do now, instead of whose conversation it is.
struct ChatShareTitleInPlace: ViewModifier {
    let isSharing: Bool

    func body(content: Content) -> some View {
        if isSharing { Text(L10n.t("chat.share.title")).font(GookoFont.bodySemibold) } else { content }
    }
}

private struct ChatShareButton: View {
    let title: String
    let isMain: Bool
    let isRunning: Bool
    let wide: Bool
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(GookoFont.secondarySemibold)
                .fixedSize()
                .opacity(isRunning ? 0 : 1)
                .overlay { if isRunning { ProgressView().controlSize(.small) } }
                .foregroundStyle(ink)
                .padding(.horizontal, 18)
                .padding(.vertical, 8)
                .frame(maxWidth: wide ? .infinity : nil, minHeight: 44)
                .background(fill, in: Capsule())
                .contentShape(Capsule())
        }
        .buttonStyle(.pressable)
        .accessibilityLabel(title)
        .accessibilityValue(isRunning ? L10n.t("common.loading") : "")
    }

    private var ink: Color {
        Color(uiColor: isMain && (isEnabled || isRunning) ? ChatPalette.composerActionIcon : .label)
            .opacity(isEnabled || isRunning ? 1 : 0.35)
    }

    private var fill: Color {
        isMain && (isEnabled || isRunning)
            ? Color(uiColor: ChatPalette.composerActionFill) : Color(uiColor: .secondarySystemFill)
    }
}

/// What went wrong while the image was made, and what to do about it.
struct ChatShareProblems: ViewModifier {
    let session: ChatShareSession?

    func body(content: Content) -> some View {
        content
            .alert(
                title,
                isPresented: Binding(get: { session?.problem != nil }, set: { if !$0 { session?.problem = nil } }),
                presenting: session?.problem
            ) { problem in
                switch problem {
                case .photosOff:
                    Button(L10n.t("common.cancel"), role: .cancel) {}
                    Button(L10n.t("attach.openSettings")) {
                        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                    }
                case .missingPictures(_, let action):
                    Button(L10n.t("common.retry")) { session?.run(action) }
                    Button(L10n.t("chat.share.withoutPictures")) { session?.run(action, withoutMissing: true) }
                    Button(L10n.t("common.cancel"), role: .cancel) {}
                case .tooLong, .failed:
                    Button(L10n.t("common.close"), role: .cancel) {}
                }
            } message: { problem in
                switch problem {
                case .tooLong(let messages):
                    Text(L10n.t(messages == 1 ? "chat.share.tooLong.one" : "chat.share.tooLong.other"))
                case .photosOff: Text(L10n.t("chat.share.photosOff.hint"))
                case .missingPictures: Text(L10n.t("chat.share.missing.hint"))
                case .failed: EmptyView()
                }
            }
            .onDisappear { session?.cancel() }
    }

    private var title: String {
        switch session?.problem {
        case .tooLong: L10n.t("chat.share.tooLong")
        case .photosOff: L10n.t("chat.share.photosOff")
        case .missingPictures(let count, _): L10n.plural("chat.share.missing", count: count)
        case .failed(let message): message
        case nil: ""
        }
    }
}
