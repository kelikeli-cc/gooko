import Photos
import PhotosUI
import SwiftUI

/// A local edit of the tray. Only explicit confirmation passes it to the composer.
struct PhotoSelection {
    enum Source {
        case staged(UUID)
        case recent(PHAsset)
        case picker(PhotosPickerItem)
    }

    struct Entry {
        let assetId: String?
        let source: Source

        var isVideo: Bool {
            switch source {
            case .staged: false
            case .recent(let asset): asset.mediaType == .video
            case .picker(let item): VideoAttachment.isVideo(item)
            }
        }

        var stagedId: UUID? {
            if case .staged(let id) = source { return id }
            return nil
        }
    }

    private let original: [Entry]
    private(set) var entries: [Entry]
    let limit: Int

    init(staged: [StagedAttachment], limit: Int) {
        original = staged.map { Entry(assetId: $0.assetId, source: .staged($0.id)) }
        entries = original
        self.limit = limit
    }

    var removedIds: Set<UUID> {
        Set(original.compactMap(\.stagedId)).subtracting(entries.compactMap(\.stagedId))
    }

    var confirmationTitle: String? {
        guard entries.map(\.stagedId) != original.map(\.stagedId) else { return nil }
        let additions = entries.filter { $0.stagedId == nil }
        if additions.isEmpty || !removedIds.isEmpty { return L10n.t("common.done") }
        let videos = additions.count { $0.isVideo }
        if videos == 0 { return L10n.plural("attach.addPhotos", count: additions.count) }
        if videos == additions.count { return L10n.plural("attach.addVideos", count: videos) }
        return L10n.t("attach.addItems", additions.count)
    }

    var full: Bool { entries.count >= limit }

    var pickerLimit: Int { max(0, limit - entries.count { $0.assetId == nil }) }

    func number(for assetId: String) -> Int? {
        entries.firstIndex { $0.assetId == assetId }.map { $0 + 1 }
    }

    mutating func toggle(_ asset: PHAsset) {
        if let index = entries.firstIndex(where: { $0.assetId == asset.localIdentifier }) {
            entries.remove(at: index)
        } else if !full {
            entries.append(entry(for: asset.localIdentifier, source: .recent(asset)))
        }
    }

    // A single-selection picker doesn't support preselection.
    var preselected: [PhotosPickerItem] {
        guard pickerLimit > 1 else { return [] }
        return entries.compactMap(\.assetId).map { PhotosPickerItem(itemIdentifier: $0) }
    }

    mutating func applyPicker(_ items: [PhotosPickerItem]) {
        let selected = Set(items.compactMap(\.itemIdentifier))
        entries.removeAll { entry in entry.assetId.map { !selected.contains($0) } ?? false }
        for item in items where !full {
            if let assetId = item.itemIdentifier, number(for: assetId) != nil { continue }
            entries.append(entry(for: item.itemIdentifier, source: .picker(item)))
        }
    }

    private func entry(for assetId: String?, source: Source) -> Entry {
        // Re-selecting an existing upload within the same sheet should not upload it twice.
        if let assetId, let existing = original.first(where: { $0.assetId == assetId }) { return existing }
        return Entry(assetId: assetId, source: source)
    }
}
