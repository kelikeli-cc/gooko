import Photos
import PhotosUI
import SwiftUI

/// What the sheet hands the composer once it has closed: only an explicit confirmation commits the chosen photos.
/// Camera and Files open their picker without committing unconfirmed selections; the full library opens with them
/// chosen, and its own confirm adds them (`LibraryPicker`).
enum AttachAction {
    case photos(PhotoSelection)
    case camera
    case files
    case library(PhotoSelection)

    var committedSelection: PhotoSelection? {
        if case .photos(let selection) = self { return selection }
        return nil
    }
}

struct AttachSheet: View {
    @State private var selection: PhotoSelection
    private let initialStagedFull: Bool
    @Binding var action: AttachAction?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    private let horizontalInset: CGFloat = 16
    /// The bar's buttons: a full touch target, and the same height whichever of them shows.
    private let barHeight: CGFloat = 44
    private let tileSpacing: CGFloat = 3
    /// Tiles across the screen: the last one cut by the edge says the row scrolls.
    private let visibleTiles: CGFloat = 4.3
    private let recentLimit = 200
    @State private var side: CGFloat = 88
    @State private var authorization: PHAuthorizationStatus
    @State private var assets: [PHAsset] = []
    @State private var loadedRecents = false
    @State private var manager = PHCachingImageManager()
    @State private var reload = 0
    @State private var contentHeight: CGFloat

    init(staged: [StagedAttachment], limit: Int, action: Binding<AttachAction?>) {
        let auth = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        _selection = State(initialValue: PhotoSelection(staged: staged, limit: limit))
        _authorization = State(initialValue: auth)
        _contentHeight = State(initialValue: (auth == .authorized || auth == .limited) ? 216 : 128)
        self.initialStagedFull = staged.count >= limit
        _action = action
    }

    private var canShowRecents: Bool { authorization == .authorized || authorization == .limited }

    var body: some View {
        let title = selection.confirmationTitle
        ScrollView {
            content(confirmationTitle: title)
                .onGeometryChange(for: CGSize.self) {
                    $0.size
                } action: { size in
                    let available = size.width - horizontalInset - floor(visibleTiles) * tileSpacing
                    guard available > 0 else { return }
                    side = min(140, floor(available / visibleTiles))
                    // Avoid shrinking before the initial recents fetch returns, which bounces the sheet open.
                    if !canShowRecents || loadedRecents || ceil(size.height) >= contentHeight {
                        contentHeight = ceil(size.height)
                    }
                }
        }
        .scrollBounceBehavior(.basedOnSize)
        .animation(.snappy(duration: 0.2), value: title != nil)
        .animation(.snappy(duration: 0.2), value: selection.full)
        .presentationDetents([.height(contentHeight)])
        .presentationDragIndicator(.visible)
        .task(id: reload) {
            authorization = PHPhotoLibrary.authorizationStatus(for: .readWrite)
            guard canShowRecents else {
                assets = []
                loadedRecents = true
                return
            }
            let results = await RecentPhotos.fetch(limit: recentLimit)
            if !Task.isCancelled {
                assets = results
                loadedRecents = true
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { reload += 1 }
        }
    }

    private func confirmation(_ title: String) -> some View {
        Button {
            open(.photos(selection))
        } label: {
            Text(title)
                .font(GookoFont.secondarySemibold.monospacedDigit())
                .foregroundStyle(Color(uiColor: ChatPalette.composerActionIcon))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .padding(.horizontal, 16)
                .frame(maxWidth: .infinity, minHeight: barHeight)
                .background(Color(uiColor: ChatPalette.composerActionFill), in: .capsule)
                .contentShape(.capsule)
        }
        .buttonStyle(AttachButtonStyle())
    }

    /// A secondary action of the bar (Files).
    private func barButton(_ title: String, icon: String, fills: Bool, perform: @escaping () -> Void) -> some View {
        Button(action: perform) {
            Label(title, systemImage: icon)
                .labelStyle(BarLabelStyle())
                .font(GookoFont.secondaryMedium)
                .foregroundStyle(.primary)
                .lineLimit(1)
                .padding(.horizontal, 18)
                .frame(maxWidth: fills ? .infinity : nil, minHeight: barHeight)
                .background(Color(.tertiarySystemFill), in: .capsule)
                .contentShape(.capsule)
        }
        .buttonStyle(AttachButtonStyle())
    }

    /// Files, and once photos are chosen, the button that adds them: one row, so choosing never changes the height.
    private func actionBar(confirmationTitle: String?) -> some View {
        HStack(spacing: 8) {
            barButton(L10n.t("common.files"), icon: "folder", fills: confirmationTitle == nil) { open(.files) }
                .disabled(initialStagedFull)
            if let confirmationTitle {
                confirmation(confirmationTitle)
                    .motionTransition(.opacity.combined(with: .scale(scale: 0.96)))
            }
        }
        .padding(.horizontal, horizontalInset)
        .padding(.top, 2)
    }

    private var media: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Text(L10n.t("attach.media"))
                    .font(GookoFont.secondarySemibold)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
                if authorization == .limited {
                    Button {
                        Task {
                            await RecentPhotos.manageLimitedSelection()
                            reload += 1
                        }
                    } label: {
                        Text(L10n.t("attach.manage"))
                            .font(GookoFont.secondaryMedium)
                            .foregroundStyle(Color(uiColor: .link))
                            .frame(minHeight: 44)
                            .contentShape(.rect)
                    }
                    .buttonStyle(AttachButtonStyle())
                }
                Button {
                    // This sheet closes first; the composer opens the library once it has.
                    open(.library(selection))
                } label: {
                    Text(L10n.t("attach.library"))
                        .font(GookoFont.secondaryMedium)
                        .foregroundStyle(Color(uiColor: .link))
                        .frame(minHeight: 44)
                        .contentShape(.rect)
                }
                .buttonStyle(AttachButtonStyle())
                .disabled(selection.pickerLimit == 0 || (selection.pickerLimit == 1 && selection.full))
            }
            .padding(.horizontal, horizontalInset)
            .padding(.top, 12)

            if !canShowRecents {
                // Without access the row still offers the camera, and says what a tap on the rest does.
                HStack(spacing: tileSpacing) {
                    camera
                    if authorization != .restricted { accessTile }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, horizontalInset)
                .padding(.bottom, 12)
            } else if canShowRecents {
                // One row that scrolls sideways through the recent photos, newest first after the camera.
                ScrollView(.horizontal) {
                    LazyHStack(spacing: tileSpacing) {
                        camera
                        ForEach(assets, id: \.localIdentifier) { asset in
                            thumbnail(asset)
                        }
                    }
                    .padding(.horizontal, horizontalInset)
                }
                .scrollIndicators(.hidden)
                .frame(height: side)
                .padding(.bottom, 12)
            }
        }
    }

    private func content(confirmationTitle: String?) -> some View {
        VStack(spacing: 0) {
            media
            actionBar(confirmationTitle: confirmationTitle)
            if selection.full {
                Text(L10n.t("composer.attachLimit", selection.limit))
                    .font(GookoFont.meta).foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, horizontalInset)
                    .padding(.top, 8)
            }
        }
    }

    private func open(_ target: AttachAction) {
        action = target
        dismiss()
    }

    /// Where the recent photos would be: asks for access, or after a refusal opens Settings, which is where it changes.
    private var accessTile: some View {
        let shape = RoundedRectangle(cornerRadius: RecentThumbnail.cornerRadius, style: .continuous)
        let refused = authorization == .denied
        return Button {
            if refused {
                if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
            } else {
                Task {
                    authorization = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
                    reload += 1
                }
            }
        } label: {
            VStack(spacing: 8) {
                Text(L10n.t(refused ? "attach.accessOff" : "attach.recentHere"))
                    .font(GookoFont.meta)
                    .foregroundStyle(.secondary)
                Text(L10n.t(refused ? "attach.openSettings" : "attach.allowAccess"))
                    .font(GookoFont.metaSemibold)
                    .foregroundStyle(Color(uiColor: ChatPalette.composerActionIcon))
                    .padding(.horizontal, 14)
                    .frame(minHeight: GookoButton.pillMinHeight)
                    .background(Color(uiColor: ChatPalette.composerActionFill), in: .capsule)
            }
            .multilineTextAlignment(.center)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: side)
            .background(.primary.opacity(0.07), in: shape)
            .overlay(shape.strokeBorder(.primary.opacity(0.08), lineWidth: 0.5))
            .contentShape(shape)
        }
        .buttonStyle(AttachButtonStyle(highlightRadius: RecentThumbnail.cornerRadius))
    }

    private var camera: some View {
        let shape = RoundedRectangle(cornerRadius: RecentThumbnail.cornerRadius, style: .continuous)
        return Button {
            open(.camera)
        } label: {
            Image(systemName: "camera")
                .font(.title2)
                .foregroundStyle(.primary.opacity(0.85))
                .frame(width: side, height: side)
                .background(.primary.opacity(0.07), in: shape)
                .overlay(shape.strokeBorder(.primary.opacity(0.08), lineWidth: 0.5))
                .contentShape(shape)
        }
        .accessibilityLabel(L10n.t("composer.camera"))
        .buttonStyle(AttachButtonStyle(highlightRadius: RecentThumbnail.cornerRadius))
        .disabled(!CameraPicker.isAvailable || initialStagedFull)
    }

    private func thumbnail(_ asset: PHAsset) -> some View {
        let number = selection.number(for: asset.localIdentifier)
        let name = L10n.t(asset.mediaType == .video ? "attach.video" : "attach.photo")
        return Button {
            selection.toggle(asset)
        } label: {
            RecentThumbnail(asset: asset, manager: manager, size: side, number: number)
        }
        .contentShape(RoundedRectangle(cornerRadius: RecentThumbnail.cornerRadius, style: .continuous))
        .buttonStyle(AttachButtonStyle())
        .disabled(selection.full && number == nil)
        .accessibilityLabel([name, asset.creationDate?.formatted()].compactMap { $0 }.joined(separator: ", "))
        .accessibilityValue(number.map { L10n.t("attach.selected", $0, selection.entries.count) } ?? "")
        .accessibilityAddTraits(number == nil ? [] : .isSelected)
    }
}

/// Icon and title close together, as in a capsule button.
private struct BarLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 6) {
            configuration.icon
            configuration.title
        }
    }
}

private struct AttachButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    var highlightRadius: CGFloat?

    func makeBody(configuration: Configuration) -> some View {
        let pressed = enabled && configuration.isPressed
        configuration.label
            .opacity(enabled ? (pressed && highlightRadius == nil ? 0.6 : 1) : 0.45)
            .background {
                if let highlightRadius {
                    RoundedRectangle(cornerRadius: highlightRadius, style: .continuous)
                        .fill(Color(.tertiarySystemFill))
                        .opacity(pressed ? 1 : 0)
                }
            }
            .animation(pressed ? nil : .easeOut(duration: 0.12), value: pressed)
    }
}
