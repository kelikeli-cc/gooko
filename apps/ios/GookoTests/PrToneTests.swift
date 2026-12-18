import Testing
@testable import Gooko

@Suite("PR tone")
struct PrToneTests {
    private func pr(_ state: String, draft: Bool = false, checks: String? = nil) -> ConversationPrSummary {
        ConversationPrSummary(number: 1, url: "https://example.com/pull/1", state: state, draft: draft, checks: checks)
    }

    @Test("Lifecycle first, then checks, then draft")
    func mapsTone() {
        #expect(PrTone(pr("OPEN")) == .open)
        #expect(PrTone(pr("OPEN", checks: "pass")) == .open)
        #expect(PrTone(pr("OPEN", draft: true)) == .draft)
        #expect(PrTone(pr("OPEN", draft: true, checks: "fail")) == .failed)
        #expect(PrTone(pr("OPEN", checks: "pending")) == .pending)
        #expect(PrTone(pr("CLOSED", checks: "fail")) == .closed)
        #expect(PrTone(pr("merged", checks: "pending")) == .merged)
    }
}
