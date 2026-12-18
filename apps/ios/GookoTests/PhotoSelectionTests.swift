import Foundation
import PhotosUI
import SwiftUI
import Testing
@testable import Gooko

@Suite("Attachment sheet")
struct PhotoSelectionTests {
    @Test("Choosing and then clearing photos keeps the original file and leaves the draft untouched")
    func cancelBeforeDismissal() {
        let file = StagedAttachment(name: "notes.txt")
        var selection = PhotoSelection(staged: [file], limit: 12)
        selection.applyPicker([PhotosPickerItem(itemIdentifier: "a"), PhotosPickerItem(itemIdentifier: "b")])
        #expect(selection.number(for: "a") == 2)
        #expect(selection.number(for: "b") == 3)
        selection.applyPicker([])
        #expect(selection.entries.compactMap(\.stagedId) == [file.id])
        #expect(selection.entries.count == 1)
        #expect(selection.removedIds.isEmpty)
    }

    @Test("An existing photo can be deselected, reselected and preselected without uploading again")
    func reselect() {
        let original = StagedAttachment(name: "photo.jpg", assetId: "a")
        var selection = PhotoSelection(staged: [original], limit: 12)
        let b = PhotosPickerItem(itemIdentifier: "b")
        let preselected = selection.preselected
        #expect(preselected.map(\.itemIdentifier) == ["a"])
        selection.applyPicker([b])
        #expect(selection.removedIds == [original.id])
        selection.applyPicker([b] + preselected)
        #expect(selection.number(for: "a") == 2)
        #expect(selection.entries.last?.stagedId == original.id)
        #expect(selection.removedIds.isEmpty)
    }

    @Test("Files and photos share twelve slots, including when one slot remains")
    func mixedLimit() {
        let files = (0..<11).map { StagedAttachment(name: "file-\($0)") }
        var selection = PhotoSelection(staged: files, limit: 12)
        #expect(selection.pickerLimit == 1)
        selection.applyPicker([PhotosPickerItem(itemIdentifier: "a"), PhotosPickerItem(itemIdentifier: "b")])
        #expect(selection.full)
        #expect(selection.number(for: "a") == 12)
        #expect(selection.number(for: "b") == nil)
        #expect(selection.preselected.isEmpty)
    }

    @Test("Opening the full picker again keeps pending sources and skips duplicate asset identifiers")
    func preservesSource() throws {
        var selection = PhotoSelection(staged: [], limit: 12)
        let a = PhotosPickerItem(itemIdentifier: "a")
        let b = PhotosPickerItem(itemIdentifier: "b")
        selection.applyPicker([a, b, a])
        #expect(selection.entries.count == 2)
        selection.applyPicker(selection.preselected)
        #expect(selection.entries.count == 2)
        guard case .picker(let first) = try #require(selection.entries.first).source else {
            Issue.record("Missing picker source")
            return
        }
        #expect(first == a)
    }

    @Test("The confirmation counts only new photos and disappears when the sheet matches the tray")
    func confirmation() {
        L10n.withLanguage(.zhHans) {
            let previous = StagedAttachment(name: "old.jpg", assetId: "old")
            var selection = PhotoSelection(staged: [previous], limit: 12)
            let original = selection.preselected
            #expect(selection.confirmationTitle == nil)
            let first = PhotosPickerItem(itemIdentifier: "first")
            let second = PhotosPickerItem(itemIdentifier: "second")
            selection.applyPicker(original + [first])
            #expect(selection.confirmationTitle == "添加 1 张照片")
            selection.applyPicker(original + [first, second])
            #expect(selection.confirmationTitle == "添加 2 张照片")
            selection.applyPicker(original)
            #expect(selection.confirmationTitle == nil)
            selection.applyPicker([])
            #expect(selection.confirmationTitle == "完成")
        }
    }

    @MainActor
    @Test("Wide landscape thumbnail keeps strictly square measured bounds beside neighbors")
    func wideThumbnailKeepsStrictSquareBounds() {
        let wide = UIGraphicsImageRenderer(size: CGSize(width: 400, height: 100)).image { ctx in
            UIColor.systemTeal.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 400, height: 100))
        }
        let square = UIGraphicsImageRenderer(size: CGSize(width: 100, height: 100)).image { ctx in
            UIColor.systemOrange.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 100, height: 100))
        }

        // Verify the tile's measured layout bounds stay strictly 100×100 even with a 4:1 landscape image;
        // SwiftUI hit-testing isolation (`.allowsHitTesting(false)` on `.scaledToFill()`) is enforced by `scripts/guard.mjs`.
        let host = UIHostingController(
            rootView: HStack(spacing: 4) {
                RecentThumbnail(previewImage: square, size: 100, number: 1)
                RecentThumbnail(previewImage: wide, size: 100, number: nil)
            }
        )
        host.view.frame = CGRect(x: 0, y: 0, width: 204, height: 100)
        host.view.layoutIfNeeded()
        #expect(host.sizeThatFits(in: CGSize(width: 400, height: 200)) == CGSize(width: 204, height: 100))
    }

    @Test("Switching to Camera, Files or the library never commits unconfirmed photo selections")
    func cameraAndFilesDoNotCommitSelection() {
        var selection = PhotoSelection(staged: [], limit: 12)
        selection.applyPicker([PhotosPickerItem(itemIdentifier: "unconfirmed")])
        #expect(AttachAction.camera.committedSelection == nil)
        #expect(AttachAction.files.committedSelection == nil)
        // The library opens with them chosen; only its own confirm adds them.
        #expect(AttachAction.library(selection).committedSelection == nil)
        #expect(AttachAction.photos(selection).committedSelection?.entries.count == 1)
    }
}
