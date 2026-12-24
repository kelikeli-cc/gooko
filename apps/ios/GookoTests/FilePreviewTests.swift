import Foundation
import ImageIO
import Testing
import UIKit
import UniformTypeIdentifiers

@testable import Gooko

/// What a file is and its mark (the desktop app's cases too), tall pictures from the cache to the full-screen viewer,
/// and the names files get when they leave the app.
@Suite("File previews")
struct FilePreviewTests {
    @Test("A name says what a file is, and the mark is drawn, as on the desktop")
    func kinds() throws {
        struct Fixture: Decodable {
            struct Case: Decodable {
                let name: String
                let kind: String?
                let icon: String?
            }
            let cases: [Case]
        }
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../test/fixtures/file-kinds.json")
        for item in try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: file)).cases {
            #expect(FilePreviewRules.kind(forName: item.name) == item.kind, "\(item.name)")
            #expect(FilePreviewRules.icon(forName: item.name)?.rawValue == item.icon, "\(item.name)")
        }
        #expect(ChatLinkIcon.forFile("README") == .file)
    }

    @Test("A mark's filled part has no gap where the line crosses it")
    func filledPartMeetsLine() {
        // On the PDF's folded corner, under both the page's outline and the fold.
        #expect(ChatLinkIcon.pdf.cgPath.contains(CGPoint(x: 17, y: 5.15)))
    }

    /// A picture whose rows of pixels say where they are: red at the top, blue below.
    private static func picture(_ width: Int, _ height: Int, orientation: Int = 1, as type: UTType = .png) throws
        -> Data
    {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let size = CGSize(width: width, height: height)
        let image = UIGraphicsImageRenderer(size: size, format: format).image { context in
            UIColor.blue.setFill()
            context.fill(CGRect(origin: .zero, size: size))
            UIColor.red.setFill()
            context.fill(CGRect(x: 0, y: 0, width: width, height: width))
        }
        let data = NSMutableData()
        let destination = try #require(
            CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(
            destination, try #require(image.cgImage), [kCGImagePropertyOrientation: orientation] as CFDictionary)
        #expect(CGImageDestinationFinalize(destination))
        return data as Data
    }

    @Test("A tall picture's thumbnail is its top, sharp across its whole width, and its real shape is known")
    func tallThumbnail() throws {
        let decoded = try #require(
            FileCache.decode(from: Self.picture(800, 8000), maxPixelSize: 640, topOnly: true))
        #expect(decoded.fullSize == CGSize(width: 800, height: 8000))
        #expect(decoded.image.size == CGSize(width: 640, height: 640))
        let bottom = try #require(decoded.image.cgImage?.cropping(to: CGRect(x: 320, y: 620, width: 1, height: 1)))
        var pixel = [UInt8](repeating: 0, count: 4)
        let context = CGContext(
            data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        context?.draw(bottom, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        #expect(pixel[0] > 200 && pixel[2] < 60, "the square must be the top of the picture")
    }

    @Test("Opened whole, a tall picture keeps its width, within what a layer can hold")
    func tallWhole() throws {
        let data = try Self.picture(800, 8000)
        let whole = try #require(FileCache.decode(from: data, maxPixelSize: 2560, topOnly: false))
        #expect(whole.image.size == CGSize(width: 800, height: 8000))
        #expect(FileCache.decodedLongSide(of: CGSize(width: 1080, height: 90_000), maxPixelSize: 2560) <= 16_384)
        let ordinary = CGSize(width: 4000, height: 3000)
        #expect(FileCache.decodedLongSide(of: ordinary, maxPixelSize: 2560) == 2560)
    }

    @Test("A picture turned by its EXIF orientation is judged as it is shown")
    func turnedPicture() throws {
        // Stored 3000 wide and 400 high, shown the other way round.
        let turned = try #require(
            FileCache.decode(
                from: Self.picture(3000, 400, orientation: 6, as: .jpeg), maxPixelSize: 960, topOnly: true))
        #expect(turned.fullSize == CGSize(width: 400, height: 3000))
        #expect(turned.image.size.width == turned.image.size.height)
    }

    @Test("A long screenshot is sent wide enough to read")
    func longScreenshotUpload() async throws {
        let prepared = try #require(
            await FileCache.preparePhotoForUpload(rawData: Self.picture(800, 8000), index: 0))
        let sent = try #require(UIImage(data: prepared.data))
        #expect(sent.size.width == 800)
        #expect(sent.size.height == 8000)
    }

    @Test("A tall picture takes a square in its row, not a strip as long as itself or a sliver")
    func tallRow() throws {
        let id = String(repeating: "e", count: 64)
        let poster = FileObject(
            id: id, name: "poster.png", mediaType: "image/png", size: 9, width: 1080, height: 9000)
        let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))
        let context = ChatLayoutContext(width: 390, palette: palette, expanded: [])
        let sent = ChatRow(id: "u", kind: .user(text: "", files: [poster], answers: []), gapAbove: 0)
        let shown = ChatRow(
            id: "a",
            kind: .assistant(
                segments: [.text(id: "t", markdown: "![x](gooko://files/\(id))")], toolImages: [], stop: nil,
                files: [id: poster], streaming: false),
            gapAbove: 0)
        for row in [sent, shown] {
            let frame = ChatRowLayoutEngine.layout(row, context: context).nodes.compactMap { node -> CGRect? in
                if case .image(let rect, _) = node { return rect }
                return nil
            }.first
            #expect(frame?.size == CGSize(width: 240, height: 240), "\(row.id)")
        }
        #expect(ChatImageSource.file(poster).isTall)
    }

    @Test("Full screen, a tall picture is as wide as the page and starts below the buttons; others are shown whole")
    func viewerLayout() {
        let page = CGSize(width: 400, height: 800)
        let safeArea = UIEdgeInsets(top: 60, left: 0, bottom: 34, right: 0)
        let tall = ImageViewerLayout(page: page, safeArea: safeArea, isTall: true)
        #expect(tall.size(of: CGSize(width: 1000, height: 10_000)) == CGSize(width: 400, height: 4000))
        // The preview is only the top: it must lie exactly where the whole picture's top will be.
        let preview = tall.frame(of: CGSize(width: 640, height: 640))
        #expect(preview == CGRect(x: 0, y: tall.insets.top, width: 400, height: 400))
        #expect(tall.insets.top > safeArea.top)
        let whole = ImageViewerLayout(page: page, safeArea: safeArea, isTall: false)
        #expect(whole.frame(of: CGSize(width: 1000, height: 500)) == CGRect(x: 0, y: 300, width: 400, height: 200))
        #expect(whole.insets == .zero)
    }

    @Test("Quick Look gets code as text: main.ts is not a video stream, and a PDF stays itself")
    func readableInQuickLook() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        for (name, shown) in [("main.ts", "main.ts.txt"), ("main.go", "main.go.txt"), ("report.pdf", "report.pdf")] {
            let file = folder.appendingPathComponent(name)
            try Data("content".utf8).write(to: file)
            let (url, isCut) = HostFilePreviewController.readable(file)
            #expect(!isCut)
            #expect(url.lastPathComponent == shown)
            #expect(try Data(contentsOf: url) == Data("content".utf8))
        }
    }

    @Test("Quick Look gets only the first lines of a large log: laying out all of it would hang the app")
    func largeTextInQuickLook() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let line = "第一行 first line\n"
        for (name, end) in [("server.log", "\n"), ("one-line.txt", "行")] {
            let file = folder.appendingPathComponent(name)
            let text = String(repeating: end == "\n" ? line : "行", count: 1_000_000)
            try Data(text.utf8).write(to: file)
            let (url, isCut) = HostFilePreviewController.readable(file)
            #expect(isCut && url != file)
            let shown = try Data(contentsOf: url)
            #expect(shown.count <= 2 * 1024 * 1024)
            #expect(try #require(String(data: shown, encoding: .utf8)).hasSuffix(end))
        }
    }

    @Test("A picture too large to hold in memory is not decoded: iOS would end the app")
    func oversizedPicture() throws {
        // The header alone says 20,000 by 20,000: an ordinary picture with its size written over.
        var data = try Self.picture(8, 8)
        #expect(FileCache.decode(from: data, maxPixelSize: 640, topOnly: true) != nil)
        for at in [16, 20] { data.replaceSubrange(at..<at + 4, with: [0, 0, 0x4E, 0x20]) }
        let sum = data[12..<29].reduce(UInt32.max) { sum, byte in
            (0..<8).reduce(sum ^ UInt32(byte)) { value, _ in value & 1 == 1 ? (value >> 1) ^ 0xEDB8_8320 : value >> 1 }
        }
        withUnsafeBytes(of: (~sum).bigEndian) { data.replaceSubrange(29..<33, with: $0) }
        #expect(FileCache.decode(from: data, maxPixelSize: 640, topOnly: true) == nil)
        #expect(FilePreviewRules.isOversized(CGSize(width: 20_000, height: 20_000)))
        #expect(!FilePreviewRules.isOversized(CGSize(width: 8064, height: 6048)))
    }

    @Test("Making room on disk spares the file just opened, though it is larger than the whole limit")
    func pruneSparesOpenFile() throws {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? fm.removeItem(at: root) }
        let (thumbs, blobs, open) = (
            root.appendingPathComponent("thumbs"), root.appendingPathComponent("blobs"),
            root.appendingPathComponent("open")
        )
        for folder in [thumbs, blobs, open] { try fm.createDirectory(at: folder, withIntermediateDirectories: true) }
        let old = blobs.appendingPathComponent("old")
        let opened = blobs.appendingPathComponent("opened")
        for file in [old, opened] { try Data(count: 4096).write(to: file) }
        try fm.setAttributes([.modificationDate: Date(timeIntervalSinceNow: -86_400)], ofItemAtPath: old.path)
        FileCache.pruneDiskIfNeeded(thumbs: thumbs, blobs: blobs, open: open, maxDiskBytes: 1024)
        #expect(!fm.fileExists(atPath: old.path))
        #expect(fm.fileExists(atPath: opened.path))
    }

    @Test("A picture named by its caption leaves the app with an extension; a named file keeps its own")
    func sharedNames() {
        #expect(HostFile.named("活动海报", mediaType: "image/png") == "活动海报.png")
        #expect(HostFile.named("main.ts", mediaType: "video/mp2t") == "main.ts")
        #expect(HostFile(image: .pending(path: "/tmp/a.png")) == nil)
    }

    @Test("A long press on a file's chip finds that file")
    func chipFile() throws {
        let file = FileObject(
            id: String(repeating: "f", count: 64), name: "q4.csv", mediaType: "text/csv", size: 9,
            sourcePath: "/Users/me/q4.csv")
        let palette = ChatPalette.resolve(UITraitCollection(userInterfaceStyle: .light))
        let layout = ChatRowLayoutEngine.layout(
            ChatRow(id: "u", kind: .user(text: "", files: [file], answers: []), gapAbove: 0),
            context: ChatLayoutContext(width: 390, palette: palette, expanded: []))
        let chip = try #require(
            layout.nodes.compactMap { node -> CGRect? in
                if case .fileMark(let rect, .spreadsheet) = node { return rect }
                return nil
            }.first)
        let found = layout.file(at: CGPoint(x: chip.midX, y: chip.midY))
        #expect(found == HostFile(fileId: file.id, sourcePath: "/Users/me/q4.csv", name: "q4.csv"))
        #expect(layout.file(at: CGPoint(x: 1, y: chip.midY)) == nil)
    }
}
