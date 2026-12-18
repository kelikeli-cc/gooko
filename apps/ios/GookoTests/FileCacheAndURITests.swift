import Foundation
import Testing
@testable import Gooko

@Suite("FileCache and GookoURI")
struct FileCacheAndURITests {
    @Test("GookoURI parses valid files, fs, pending, and rejects malformed or unknown gooko: URIs")
    func parsesGookoURIs() {
        let fid = String(repeating: "a", count: 64)
        #expect(GookoURI.parse("gooko://files/\(fid)") == .file(id: fid, line: nil, lineEnd: nil))
        #expect(GookoURI.parse("gooko://files/\(fid)#L12-L20") == .file(id: fid, line: 12, lineEnd: 20))
        #expect(
            GookoURI.parse("gooko://fs?kind=file&path=%2FUsers%2Fme%2FC%2B%2B%20doc.pdf")
                == .fs(path: "/Users/me/C++ doc.pdf", kind: "file", line: nil, lineEnd: nil))
        #expect(
            GookoURI.parse("gooko://fs?kind=dir&path=%2FUsers%2Fme%2Fsrc")
                == .fs(path: "/Users/me/src", kind: "dir", line: nil, lineEnd: nil))
        #expect(
            GookoURI.parse("gooko://pending?kind=img&name=shot.png")
                == .pending(kind: "img", name: "shot.png"))
        // Invalid file id or unknown authority returns .unknown so UI traps it safely.
        if case .unknown = GookoURI.parse("gooko://files/not-a-sha") {
        } else {
            Issue.record("Expected .unknown for invalid file id")
        }
        if case .unknown = GookoURI.parse("gooko://evil/path") {
        } else {
            Issue.record("Expected .unknown for unknown gooko authority")
        }
        // Non-gooko URLs return nil.
        #expect(GookoURI.parse("https://example.com/a.png") == nil)
    }

    @Test("GookoURI.humanize restores source paths and filenames for clipboard copy")
    func humanizesGookoURIs() {
        let fid = String(repeating: "b", count: 64)
        let file = FileObject(
            id: fid, name: "report.pdf", mediaType: "application/pdf", size: 100, sourcePath: "/Users/me/report.pdf")
        let md = "See [report](gooko://files/\(fid)#L3) and [dir](gooko://fs?kind=dir&path=%2FUsers%2Fme%2Fsrc)."
        let humanized = GookoURI.humanize(md, files: [fid: file])
        #expect(humanized == "See [report](/Users/me/report.pdf#L3) and [dir](/Users/me/src).")
        #expect(!humanized.contains("gooko://"))
    }

    @Test("GookoURI.humanize reads Markdown the way the desktop app does: code stays, spaced paths keep the link valid")
    func humanizesLikeDesktop() {
        let fid = String(repeating: "b", count: 64)
        let file = FileObject(
            id: fid, name: "report.pdf", mediaType: "application/pdf", size: 100,
            sourcePath: "/Users/me/My Docs/report.pdf")
        let files = [fid: file]
        // A fenced block and a code span are shown as written.
        let fenced = "```\ngooko://files/\(fid)\n```\nSee `gooko://files/\(fid)` and gooko://files/\(fid)"
        #expect(
            GookoURI.humanize(fenced, files: files)
                == "```\ngooko://files/\(fid)\n```\nSee `gooko://files/\(fid)` and /Users/me/My Docs/report.pdf")
        // Inside a link destination a path with a space is wrapped; a bare line number fragment is kept.
        #expect(
            GookoURI.humanize("[r](gooko://files/\(fid)#12)", files: files) == "[r](</Users/me/My Docs/report.pdf#12>)")
        #expect(
            GookoURI.humanize("[d](gooko://fs/?kind=dir&path=%2FUsers%2Fme%2Fa%20b#L3-L4)")
                == "[d](</Users/me/a b#L3-L4>)")
        #expect(GookoURI.parse("gooko://files/\(fid)#12") == .file(id: fid, line: 12, lineEnd: nil))
        #expect(GookoURI.parse("gooko://files/\(fid)#L12-20") == .file(id: fid, line: 12, lineEnd: 20))
    }

    @Test("FileObject excludes image/svg+xml from inline raster rendering")
    func svgIsNotInlineRasterImage() {
        let fid = String(repeating: "c", count: 64)
        let svg = FileObject(id: fid, name: "icon.svg", mediaType: "image/svg+xml", size: 200)
        let png = FileObject(id: fid, name: "shot.png", mediaType: "image/png", size: 200)
        #expect(svg.isRenderableInlineImage == false)
        #expect(png.isRenderableInlineImage == true)
    }

    @Test("FileCache isolates thumbs and blobs, hardlinks QuickLook display names, and wipes on clearAll")
    func fileCacheIsolationHardlinkAndClear() async throws {
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(
            "gooko-filecache-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tmp) }
        let cache = FileCache(baseDirectory: tmp)
        let fid = String(repeating: "d", count: 64)

        let thumbURL = cache.thumbDiskURL(for: fid)
        let blobURL = cache.blobDiskURL(for: fid)
        #expect(thumbURL != blobURL)
        #expect(thumbURL.path.contains("/thumbs/"))
        #expect(blobURL.path.contains("/blobs/"))

        let payload = Data("hello pdf bytes".utf8)
        try payload.write(to: blobURL)
        #expect(cache.existingBlobURL(for: fid) == blobURL)

        let qlURL = try cache.prepareQuickLookURL(blobURL: blobURL, id: fid, displayName: "../../evil/report.pdf")
        #expect(qlURL.lastPathComponent == "report.pdf")
        #expect(qlURL.path.contains("/open/\(fid)/report.pdf"))
        #expect(try Data(contentsOf: qlURL) == payload)

        await cache.clearAll()
        #expect(cache.existingBlobURL(for: fid) == nil)
        #expect(!FileManager.default.fileExists(atPath: qlURL.path))
    }
}
