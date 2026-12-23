import Foundation
import Testing

@testable import Gooko

/// The rules for links that every app shares, over the cases the server and the desktop app run too:
/// test/fixtures/link-icons.json (test/link-icons.test.ts) and gooko-uris.json (test/markdown-targets.test.ts).
@Suite("Link rules")
struct LinkRulesTests {
    private static func fixture<T: Decodable>(_ name: String, as type: T.Type) throws -> T {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/\(name)")
        return try JSONDecoder().decode(type, from: Data(contentsOf: file))
    }

    @Test("A link gets the mark the shared table gives it")
    func linkIcons() throws {
        struct File: Decodable {
            struct Case: Decodable {
                let why: String
                let url: String
                let icon: String?
            }
            let cases: [Case]
        }
        for item in try Self.fixture("link-icons.json", as: File.self).cases {
            let url = try #require(URL(string: item.url))
            #expect(ChatLinkIcon.match(url: url)?.rawValue == item.icon, "\(item.why): \(item.url)")
        }
    }

    @Test("Every site the shared table names has a mark to draw")
    func everySiteHasAnIcon() throws {
        struct Table: Decodable {
            struct Site: Decodable { let icon: String }
            let downloads: [String]
            let sites: [Site]
        }
        let url = try #require(Bundle.main.url(forResource: "link-icons", withExtension: "json"))
        let table = try JSONDecoder().decode(Table.self, from: Data(contentsOf: url))
        for kind in table.downloads + table.sites.map(\.icon) {
            #expect(ChatLinkIcon(rawValue: kind) != nil, "\(kind)")
        }
    }

    private struct GookoURIs: Decodable {
        struct Parsed: Decodable, Equatable {
            let kind: String
            var id: String? = nil
            var path: String? = nil
            var fsKind: String? = nil
            var targetKind: String? = nil
            var name: String? = nil
            var line: Int? = nil
            var lineEnd: Int? = nil

            init(_ uri: GookoURI) {
                switch uri {
                case .file(let id, let line, let lineEnd):
                    kind = "file"
                    self.id = id
                    self.line = line
                    self.lineEnd = lineEnd
                case .fs(let path, let fsKind, let line, let lineEnd):
                    kind = "fs"
                    self.path = path
                    self.fsKind = fsKind
                    self.line = line
                    self.lineEnd = lineEnd
                case .pending(let targetKind, let name):
                    kind = "pending"
                    self.targetKind = targetKind
                    self.name = name
                case .unknown:
                    kind = "unknown"
                }
            }
        }
        struct Parse: Decodable {
            let uri: String
            let parsed: Parsed?
        }
        struct Humanize: Decodable {
            let why: String
            let markdown: String
            let text: String
        }
        let files: [String: FileObject]
        let parse: [Parse]
        let humanize: [Humanize]
    }

    @Test("gooko:// links are read and turned back into paths as on the desktop")
    func gookoURIs() throws {
        let cases = try Self.fixture("gooko-uris.json", as: GookoURIs.self)
        for item in cases.parse {
            #expect(GookoURI.parse(item.uri).map(GookoURIs.Parsed.init) == item.parsed, "\(item.uri)")
        }
        for item in cases.humanize {
            #expect(GookoURI.humanize(item.markdown, files: cases.files) == item.text, "\(item.why)")
        }
    }
}
