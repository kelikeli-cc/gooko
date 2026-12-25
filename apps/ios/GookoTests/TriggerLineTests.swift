import Foundation
import Testing

@testable import Gooko

@Suite("What a wake-up says")
struct TriggerLineTests {
    private struct Case: Decodable {
        let line: TriggerLine
        let zh: String
        let en: String
        /// Over a reply, which says how it went, where that is said in other words.
        let zhNamed: String?
        let enNamed: String?
    }

    /// The desktop app is held to the same file (test/trigger-words.test.ts).
    @Test("Words every line as the desktop app does, and keeps it through the history cache")
    func sharedWords() throws {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(
            "../../../test/fixtures/trigger-words.json")
        let cases = try JSONDecoder().decode([Case].self, from: Data(contentsOf: file))
        #expect(cases.count > 10)
        for item in cases {
            #expect(L10n.withLanguage(.zhHans) { item.line.words } == item.zh)
            #expect(L10n.withLanguage(.en) { item.line.words } == item.en)
            #expect(L10n.withLanguage(.zhHans) { item.line.named } == item.zhNamed ?? item.zh)
            #expect(L10n.withLanguage(.en) { item.line.named } == item.enNamed ?? item.en)
            #expect(try JSONDecoder().decode(TriggerLine.self, from: JSONEncoder().encode(item.line)) == item.line)
        }
    }

    @Test("A label a newer server knows is said by its name, and does not cost the frame")
    func unknownLabel() throws {
        let line = try JSONDecoder().decode(
            TriggerLine.self, from: Data(#"{"label":"calendar","name":"Stand-up","count":2}"#.utf8))
        #expect(line == .named("Stand-up"))
    }
}
