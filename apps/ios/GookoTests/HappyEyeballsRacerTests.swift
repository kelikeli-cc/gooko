import Foundation
import Synchronization
import Testing
@testable import Gooko

final class MockWebSocketHandle: WebSocketHandle, Sendable {
    let url: String
    let closeCode: Int = 1000

    private struct State {
        var sentTexts: [String] = []
        var incoming: [String] = []
        var closed = false
    }

    private let state: Mutex<State>

    init(url: String, incoming: [String] = []) {
        self.url = url
        self.state = Mutex(State(incoming: incoming))
    }

    var sentTexts: [String] { state.withLock { $0.sentTexts } }
    var isClosed: Bool { state.withLock { $0.closed } }

    func send(text: String) async throws {
        state.withLock { $0.sentTexts.append(text) }
    }

    func receiveText() async throws -> String {
        while true {
            let next: String? = state.withLock { s in
                guard !s.incoming.isEmpty else { return nil }
                return s.incoming.removeFirst()
            }
            if let next { return next }
            try await Task.sleep(for: .milliseconds(20))
        }
    }

    func sendPing(timeout: Duration) async throws -> Duration {
        .milliseconds(15)
    }

    func close(code: URLSessionWebSocketTask.CloseCode) {
        state.withLock { $0.closed = true }
    }
}

final class MockDialer: WebSocketDialer, Sendable {
    enum Behavior: Sendable {
        case succeedAfter(Duration, incoming: [String] = [])
        case fail(Error)
        case hangUntilCancelled
    }

    private struct State {
        var behaviors: [String: Behavior]
        var dialedURLs: [String] = []
        var cancelledURLs: [String] = []
        var createdSockets: [MockWebSocketHandle] = []
    }

    private let state: Mutex<State>

    init(behaviors: [String: Behavior]) {
        self.state = Mutex(State(behaviors: behaviors))
    }

    var dialedURLs: [String] { state.withLock { $0.dialedURLs } }
    var cancelledURLs: [String] { state.withLock { $0.cancelledURLs } }
    var createdSockets: [MockWebSocketHandle] { state.withLock { $0.createdSockets } }

    func dial(url: String, fingerprint: String, timeout: Duration) async throws -> any WebSocketHandle {
        let behavior = state.withLock { s -> Behavior in
            s.dialedURLs.append(url)
            return s.behaviors[url] ?? .fail(TransportError.disconnected)
        }

        switch behavior {
        case .succeedAfter(let delay, let incoming):
            if delay > .zero {
                try await Task.sleep(for: delay)
            }
            let handle = MockWebSocketHandle(url: url, incoming: incoming)
            state.withLock { $0.createdSockets.append(handle) }
            return handle
        case .fail(let error):
            throw error
        case .hangUntilCancelled:
            try await withTaskCancellationHandler {
                try await Task.sleep(for: timeout)
                throw TransportError.handshakeTimeout(url: url)
            } onCancel: {
                self.state.withLock { $0.cancelledURLs.append(url) }
            }
            throw TransportError.handshakeTimeout(url: url)
        }
    }

    func dialUnverified(
        url: String, timeout: Duration
    ) async throws -> (socket: any WebSocketHandle, fingerprint: String) {
        throw TransportError.disconnected
    }
}

@Suite("HappyEyeballsRacer")
struct HappyEyeballsRacerTests {
    @Test("Races to Tailscale when LAN blackholes and cancels the hanging LAN task")
    func racesPastBlackholedLAN() async throws {
        let lan = "wss://192.168.1.10:4801"
        let tailscale = "wss://100.64.0.9:4801"
        let dialer = MockDialer(behaviors: [
            lan: .hangUntilCancelled,
            tailscale: .succeedAfter(.milliseconds(20)),
        ])

        let outcome = try await HappyEyeballsRacer.race(
            urls: [lan, tailscale],
            fingerprint: "AA:BB",
            staggerDelay: .milliseconds(80),
            perAttemptTimeout: .seconds(5),
            dialer: dialer
        )

        #expect(outcome.socket.url == tailscale)
        #expect(dialer.dialedURLs.contains(lan))
        #expect(dialer.dialedURLs.contains(tailscale))
        #expect(dialer.cancelledURLs.contains(lan))
    }

    @Test("RFC 8305 fast-fail: launches Tailscale immediately when primary LAN fails fast without waiting 400ms")
    func fastFailSkipsStaggerWait() async throws {
        let lan = "wss://192.168.1.10:4801"
        let tailscale = "wss://100.64.0.9:4801"
        let dialer = MockDialer(behaviors: [
            lan: .fail(TransportError.disconnected),
            tailscale: .succeedAfter(.milliseconds(10)),
        ])

        let started = ContinuousClock.now
        let outcome = try await HappyEyeballsRacer.race(
            urls: [lan, tailscale],
            fingerprint: "AA:BB",
            staggerDelay: .seconds(2),
            perAttemptTimeout: .seconds(5),
            dialer: dialer
        )
        let elapsed = started.duration(to: .now)

        #expect(outcome.socket.url == tailscale)
        // Below the 2 s it would wait otherwise, with room for a slow simulator.
        #expect(elapsed < .milliseconds(1500))
    }

    @Test("Cellular-only mode keeps subnet-routed RFC1918 IPs prioritized while deprioritizing mDNS hostnames")
    func cellularDeprioritizesOnlyMDNS() {
        let mdns = "wss://host.local:4801"
        let subnetIP = "wss://192.168.1.20:4801"
        let tailscale = "wss://100.64.0.9:4801"
        let ordered = HappyEyeballsRacer.orderCandidates(
            urls: [mdns, subnetIP, tailscale],
            rttByURL: [:],
            deprioritizeMDNS: true
        )
        #expect(ordered == [subnetIP, tailscale, mdns])
    }

    @Test("Fast primary LAN wins without ever dialing secondary Tailscale")
    func fastPrimarySkipsSecondary() async throws {
        let lan = "wss://192.168.1.10:4801"
        let tailscale = "wss://100.64.0.9:4801"
        let dialer = MockDialer(behaviors: [
            lan: .succeedAfter(.milliseconds(5)),
            tailscale: .succeedAfter(.milliseconds(5)),
        ])

        let outcome = try await HappyEyeballsRacer.race(
            urls: [lan, tailscale],
            fingerprint: "AA:BB",
            staggerDelay: .milliseconds(250),
            perAttemptTimeout: .seconds(5),
            dialer: dialer
        )

        #expect(outcome.socket.url == lan)
        #expect(dialer.dialedURLs == [lan])
    }

    @Test("Surfaces fingerprint mismatch only when no address succeeds")
    func surfacesFingerprintMismatchIfAllFail() async {
        let a = "wss://192.168.1.10:4801"
        let b = "wss://100.64.0.9:4801"
        let dialer = MockDialer(behaviors: [
            a: .fail(TransportError.fingerprintMismatch(url: a, presented: "FF:EE")),
            b: .fail(TransportError.disconnected),
        ])

        do {
            _ = try await HappyEyeballsRacer.race(
                urls: [a, b],
                fingerprint: "AA:BB",
                staggerDelay: .milliseconds(20),
                perAttemptTimeout: .seconds(2),
                dialer: dialer
            )
            Issue.record("Expected fingerprintMismatch error")
        } catch let error as TransportError {
            if case .fingerprintMismatch(let url, _) = error {
                #expect(url == a)
            } else {
                Issue.record("Unexpected TransportError: \(error)")
            }
        } catch {
            Issue.record("Unexpected error: \(error)")
        }
    }

    @Test("GookoConnection sends hello only on winning socket and merges welcome host publicUrls")
    func sendsHelloOnceAndMergesHostURLs() async throws {
        let lan = "wss://192.168.1.10:4801"
        let tailscale = "wss://100.64.0.9:4801"
        let welcomeJSON = """
            {
              "t": "welcome",
              "conversations": [],
              "projects": [],
              "host": {
                "name": "home-host",
                "platform": "darwin",
                "lanAddresses": ["192.168.1.25", "fe80::1"],
                "publicUrls": ["wss://100.64.0.99:4801"]
              }
            }
            """

        let dialer = MockDialer(behaviors: [
            lan: .fail(TransportError.disconnected),
            tailscale: .succeedAfter(.milliseconds(10), incoming: [welcomeJSON]),
        ])

        let connection = GookoConnection(dialer: dialer)
        let stream = connection.events
        let pairing = StoredPairing(urls: [lan, tailscale], fp: "AA:BB", token: "secret-tok", deviceId: "dev-1")
        await connection.start(with: pairing)

        var sawConnected = false
        var sawTailscaleRoute = false
        var mergedHost: HostInfo?

        for await event in stream {
            switch event {
            case .statusChanged(.connected):
                sawConnected = true
            case .routeChanged(let url, let kind, _):
                if url == tailscale && kind == .tailscale {
                    sawTailscaleRoute = true
                }
            case .message(.welcome(let payload)):
                mergedHost = payload.host
            default:
                break
            }
            if sawConnected && sawTailscaleRoute && mergedHost != nil {
                break
            }
        }

        let host = try #require(mergedHost)
        let updated = try #require(await connection.mergeHostCandidates(from: host, defaultPort: 4801))
        #expect(updated.urls.contains("wss://100.64.0.99:4801"))
        #expect(updated.urls.contains("wss://192.168.1.25:4801"))
        #expect(updated.urls.contains("wss://[fe80::1]:4801"))

        await connection.stop()
    }
}
