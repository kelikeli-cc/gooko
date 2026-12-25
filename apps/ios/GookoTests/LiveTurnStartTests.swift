import Foundation
import Testing

@testable import Gooko

/// The live turn's count, from when the server says it began (`ConversationState.turnStartedAt`).
@Suite("Live turn start")
struct LiveTurnStartTests {
    private static let run: Double = 1_765_000_000_000

    @Test("a turn is going and counts from the server's time, also before anything of it streams")
    @MainActor
    func fromTheServer() {
        let vm = ConversationViewModel(id: "main")
        #expect(!vm.state.isTurnGoing)
        vm.applyState(
            ConversationState(running: false, streaming: false, turnStartedAt: Self.run, model: nil, thinkingLevel: nil)
        )
        #expect(vm.state.isTurnGoing)
        #expect(vm.liveTurnStartedAt == Self.run)
        vm.applyState(.idle)
        #expect(!vm.state.isTurnGoing)
        #expect(vm.liveTurnStartedAt == nil)
    }

    @Test("the count ticks each second, also from a start a little ahead of this device's clock")
    func elapsedTicks() {
        #expect(ProcessTailWake.nextElapsedTick(now: Self.run + 2_400, startedAt: Self.run) == Self.run + 3_000)
        // The host's clock ahead of the phone's: the first second is still awaited, not dropped.
        #expect(ProcessTailWake.nextElapsedTick(now: Self.run - 300, startedAt: Self.run) == Self.run + 1_000)
        #expect(ProcessTailWake.nextElapsedTick(now: Self.run, startedAt: nil) == nil)
        #expect(ProcessTailWake.nextElapsedTick(now: Self.run + 86_400_000, startedAt: Self.run) == nil)
    }
}
