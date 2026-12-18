import Testing
@testable import Gooko

@MainActor
@Suite("A link's action waits for the list's context-menu highlight to leave the screen")
struct ChatMenuGateTests {
    @Test("Runs at once when no highlight is in flight")
    func idle() {
        let gate = ChatMenuGate()
        var ran = 0
        var dismissed = 0
        gate.run({ ran += 1 }, dismiss: { dismissed += 1 })
        #expect(ran == 1 && dismissed == 0)
        // A highlight that ended no longer holds anything back.
        gate.began()
        gate.ended()
        gate.run({ ran += 1 }, dismiss: { dismissed += 1 })
        #expect(ran == 2 && dismissed == 0)
    }

    @Test("Holds the action while a highlight is in flight, asks UIKit to end it, and runs once when it ends")
    func held() {
        let gate = ChatMenuGate()
        var ran = 0
        var dismissed = 0
        gate.began()
        gate.run({ ran += 1 }, dismiss: { dismissed += 1 })
        #expect(ran == 0 && dismissed == 1)
        gate.ended()
        #expect(ran == 1)
        gate.ended()
        #expect(ran == 1)
    }

    @Test("Runs anyway when UIKit never reports the highlight as ended")
    func unreported() async throws {
        let gate = ChatMenuGate()
        var ran = 0
        gate.began()
        gate.run({ ran += 1 }, dismiss: {})
        try await Task.sleep(for: ChatMenuGate.longest + .milliseconds(250))
        #expect(ran == 1)
        // Long after a highlight nobody ended, a tap is not held back.
        gate.began()
        try await Task.sleep(for: ChatMenuGate.longest + .milliseconds(50))
        gate.run({ ran += 1 }, dismiss: {})
        #expect(ran == 2)
    }
}
