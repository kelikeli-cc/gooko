import Photos
import PhotosUI
import SwiftUI
import UIKit

enum RecentPhotos {
    static func fetch(limit: Int = 5) async -> [PHAsset] {
        await Task.detached(priority: .userInitiated) {
            let options = PHFetchOptions()
            options.fetchLimit = limit
            options.sortDescriptors = [NSSortDescriptor(key: "addedDate", ascending: false)]
            options.predicate = NSPredicate(
                format: "mediaType == %d OR mediaType == %d",
                PHAssetMediaType.image.rawValue, PHAssetMediaType.video.rawValue)
            let assets = PHAsset.fetchAssets(with: options)
            return assets.objects(at: IndexSet(integersIn: 0..<assets.count))
        }.value
    }

    /// Lets a person who gave access to some photos change which: the sheet offers it, as the system's own prompt
    /// for it is turned off (`PHPhotoLibraryPreventAutomaticLimitedAccessAlert`).
    @MainActor
    static func manageLimitedSelection() async {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first {
            $0.activationState == .foregroundActive
        }
        var top = scene?.keyWindow?.rootViewController
        while let presented = top?.presentedViewController { top = presented }
        guard let top else { return }
        _ = await PHPhotoLibrary.shared().presentLimitedLibraryPicker(from: top)
    }

    static func imageData(_ asset: PHAsset) async -> Data? {
        await withCheckedContinuation { continuation in
            let options = PHImageRequestOptions()
            options.isNetworkAccessAllowed = true
            PHImageManager.default().requestImageDataAndOrientation(for: asset, options: options) { data, _, _, _ in
                continuation.resume(returning: data)
            }
        }
    }
}

struct RecentThumbnail: View {
    static let cornerRadius: CGFloat = 10

    let asset: PHAsset?
    let manager: PHCachingImageManager?
    let size: CGFloat
    let number: Int?
    @Environment(\.displayScale) private var scale
    @State private var image: UIImage?
    @State private var request: PHImageRequestID?

    init(asset: PHAsset, manager: PHCachingImageManager, size: CGFloat, number: Int?) {
        self.asset = asset
        self.manager = manager
        self.size = size
        self.number = number
    }

    /// Test initializer that renders an in-memory image without touching PhotoKit.
    init(previewImage: UIImage, size: CGFloat, number: Int?) {
        self.asset = nil
        self.manager = nil
        self.size = size
        self.number = number
        self._image = State(initialValue: previewImage)
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: Self.cornerRadius, style: .continuous)
        Color(.tertiarySystemFill)
            .overlay {
                if let image {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFill()
                        .allowsHitTesting(false)
                } else {
                    Image(systemName: "photo")
                        .foregroundStyle(.secondary)
                        .allowsHitTesting(false)
                }
            }
            .overlay {
                if number != nil {
                    Color.black.opacity(0.14).allowsHitTesting(false)
                }
            }
            .frame(width: size, height: size)
            .clipShape(shape)
            .overlay {
                if number != nil {
                    shape.strokeBorder(Color.primary.opacity(0.75), lineWidth: 1.5)
                } else {
                    shape.strokeBorder(.primary.opacity(0.08), lineWidth: 0.5)
                }
            }
            .overlay(alignment: .topTrailing) {
                if let number {
                    SelectionBadge(number: number)
                        .padding(5)
                        .motionTransition(.scale(scale: 0.72).combined(with: .opacity))
                }
            }
            .animation(.snappy(duration: 0.18), value: number != nil)
            .overlay(alignment: .bottomTrailing) {
                if let asset, asset.mediaType == .video {
                    Text(Duration.seconds(asset.duration.rounded()).formatted(.time(pattern: .minuteSecond)))
                        .font(GookoFont.badgeSemibold.monospacedDigit())
                        .foregroundStyle(.white)
                        .padding(.horizontal, 5).padding(.vertical, 2)
                        .background(.black.opacity(0.62), in: .capsule)
                        .padding(6)
                        .allowsHitTesting(false)
                }
            }
            .contentShape(shape)
            // Asked again when the tile's size is measured, so the picture is as sharp as the tile.
            .task(id: size * scale) {
                guard let asset, let manager else { return }
                if let request { manager.cancelImageRequest(request) }
                let options = PHImageRequestOptions()
                options.isNetworkAccessAllowed = true
                options.resizeMode = .fast
                let pixels = size * scale
                request = manager.requestImage(
                    for: asset, targetSize: CGSize(width: pixels, height: pixels),
                    contentMode: .aspectFill, options: options
                ) { result, _ in
                    if let result { Task { @MainActor in image = result } }
                }
            }
            .onDisappear {
                if let request, let manager { manager.cancelImageRequest(request) }
                request = nil
            }
    }
}

struct SelectionBadge: View {
    let number: Int

    var body: some View {
        Circle()
            .fill(Color.white)
            .shadow(color: .black.opacity(0.24), radius: 2.5, y: 1)
            .frame(width: 21, height: 21)
            .overlay {
                Text(verbatim: String(number))
                    .font(GookoFont.badgeSemibold.monospacedDigit())
                    .foregroundStyle(.black)
                    .lineLimit(1)
                    .minimumScaleFactor(0.55)
                    .padding(2)
            }
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
            .accessibilityHidden(true)
    }
}
