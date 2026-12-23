import Foundation
import Testing

@testable import Gooko

@Suite("PR tone")
struct PrToneTests {
    @Test("A pull request shows the state the server gave it; one from a newer server reads as open")
    func readsTone() throws {
        func tone(_ field: String) throws -> PrTone? {
            let json = #"{"number":1,"url":"https://example.com/pull/1","state":"OPEN","draft":false\#(field)}"#
            return try JSONDecoder().decode(ConversationPrSummary.self, from: Data(json.utf8)).tone
        }
        #expect(try tone(#","checks":"pass","tone":"failed""#) == .failed)
        #expect(try tone(#","tone":"someday""#) == .open)
        #expect(try tone("") == nil)
    }
}
