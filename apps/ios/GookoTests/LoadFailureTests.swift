import Foundation
import Testing
@testable import Gooko

@Suite("Load failures")
struct LoadFailureTests {
    @Test("A load that was cancelled shows no error; one that failed says why")
    func cancelledLoadIsSilent() async {
        let load = Task { try await Task.sleep(for: .seconds(60)) }
        load.cancel()
        guard case .failure(let cancelled) = await load.result else {
            Issue.record("The cancelled load finished")
            return
        }
        #expect(cancelled.textUnlessCancelled == nil)
        #expect(URLError(.cancelled).textUnlessCancelled == nil)

        let failure = TransportError.requestFailed("The folder is gone")
        #expect(failure.textUnlessCancelled == failure.localizedDescription)
    }

    @Test("A full-size image (50 MiB, the server's limit) loads over a 1 Mbps link before its session gives up")
    func largeImageFitsTheTimeout() {
        let session = PinnedSessionPool.session(fingerprint: "AA:BB", profile: .media)
        let seconds = Double(50 * 1024 * 1024 * 8) / 1_000_000
        #expect(session.configuration.timeoutIntervalForResource > seconds)
    }
}
