import Foundation
import Testing
@testable import Gooko

@Suite("PairingLinkParser")
struct PairingLinkTests {
    private func makeLink(payload: [String: Any]) throws -> String {
        let data = try JSONSerialization.data(withJSONObject: payload)
        let b64 = data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        return "gooko://pair#\(b64)"
    }

    @Test("Parses valid pairing link, normalizes URLs and fingerprint")
    func parsesValidLink() throws {
        let link = try makeLink(payload: [
            "v": 1,
            "urls": [
                "wss://192.168.1.10:4801/",
                "wss://192.168.1.10:4801",
                "wss://100.64.0.5:4801",
                "http://insecure.example.com",
                "wss://user:pass@evil.example.com:4801",
                "wss://example.com:4801/extra-path",
            ],
            "fp": "  ab:cd:ef  ",
            "code": "  K9X2P7  ",
        ])

        let parsed = try PairingLinkParser.parse(link)
        #expect(parsed.urls == ["wss://192.168.1.10:4801", "wss://100.64.0.5:4801"])
        #expect(parsed.fp == "AB:CD:EF")
        #expect(parsed.code == "K9X2P7")
    }

    @Test("Rejects malformed, oversized, and unsupported links")
    func rejectsInvalidLinks() throws {
        #expect(throws: PairingLinkError.invalidFormat) {
            try PairingLinkParser.parse("https://example.com")
        }
        #expect(throws: PairingLinkError.tooLong) {
            try PairingLinkParser.parse("gooko://pair#" + String(repeating: "A", count: 8200))
        }

        let v2 = try makeLink(payload: [
            "v": 2,
            "urls": ["wss://192.168.1.10:4801"],
            "fp": "AA:BB",
            "code": "ABC",
        ])
        #expect(throws: PairingLinkError.unsupportedVersion(2)) {
            try PairingLinkParser.parse(v2)
        }

        let noWss = try makeLink(payload: [
            "v": 1,
            "urls": ["ws://192.168.1.10:4801"],
            "fp": "AA:BB",
            "code": "ABC",
        ])
        #expect(throws: PairingLinkError.noValidServerURLs) {
            try PairingLinkParser.parse(noWss)
        }
    }

    @Test("Classifies local, Tailscale CGNAT, and remote routes")
    func classifiesRoutes() {
        #expect(PairingLinkParser.routeKind(for: "wss://192.168.1.50:4801") == .local)
        #expect(PairingLinkParser.routeKind(for: "wss://10.0.0.2:4801") == .local)
        #expect(PairingLinkParser.routeKind(for: "wss://172.16.0.8:4801") == .local)  // guard: example
        #expect(PairingLinkParser.routeKind(for: "wss://host.local:4801") == .local)
        #expect(PairingLinkParser.routeKind(for: "wss://100.64.0.1:4801") == .tailscale)
        #expect(PairingLinkParser.routeKind(for: "wss://100.127.255.254:4801") == .tailscale)  // guard: example
        #expect(PairingLinkParser.routeKind(for: "wss://100.128.0.1:4801") == .remote)
        #expect(PairingLinkParser.routeKind(for: "wss://gooko.example.com:4801") == .remote)
    }

    @Test("Parses conversation and pair deep links")
    func parsesDeepLinks() throws {
        let convURL = try #require(URL(string: "gooko://conversation/main"))
        #expect(PairingLinkParser.parseDeepLink(convURL) == .conversation("main"))

        let pairRaw = try makeLink(payload: [
            "v": 1,
            "urls": ["wss://100.64.0.5:4801"],
            "fp": "AA:BB",
            "code": "CODE1",
        ])
        let pairURL = try #require(URL(string: pairRaw))
        if case .pair(let parsed) = PairingLinkParser.parseDeepLink(pairURL) {
            #expect(parsed.code == "CODE1")
        } else {
            Issue.record("Expected pair deep link")
        }
    }

    @Test("PairingPermissionRetry retries across consecutive Wireless Data and Local Network alerts")
    @MainActor
    func retriesAcrossPermissionPrompts() async throws {
        var attempts = 0
        var active = true
        var waitCalls = 0
        var onResign: (@MainActor () -> Void)?

        let value = try await PairingPermissionRetry.run(
            maxRetries: 2,
            permissionAlertGrace: .milliseconds(5),
            postResumeSettle: .milliseconds(1),
            isAppActive: { active },
            watchResignActive: { handler in
                onResign = handler
                return { onResign = nil }
            },
            waitUntilActive: {
                waitCalls += 1
                active = true
            }
        ) {
            attempts += 1
            if attempts <= 2 {
                active = false
                onResign?()
                throw TransportError.disconnected
            }
            return "paired"
        }

        #expect(value == "paired")
        #expect(attempts == 3)
        #expect(waitCalls == 2)
    }

    @Test("PairingPermissionRetry fails immediately without retrying on non-retryable errors or when no alert appeared")
    @MainActor
    func doesNotRetryTerminalOrRealErrors() async {
        var fpAttempts = 0
        await #expect(throws: TransportError.fingerprintMismatch(url: "wss://192.168.1.10:4801", presented: "BB")) {
            _ = try await PairingPermissionRetry.run(
                maxRetries: 2,
                permissionAlertGrace: .milliseconds(5),
                postResumeSettle: .milliseconds(1),
                isAppActive: { false },
                watchResignActive: { _ in {} },
                waitUntilActive: {}
            ) {
                fpAttempts += 1
                throw TransportError.fingerprintMismatch(url: "wss://192.168.1.10:4801", presented: "BB")
            }
        }
        #expect(fpAttempts == 1)

        var realErrorAttempts = 0
        await #expect(throws: TransportError.disconnected) {
            _ = try await PairingPermissionRetry.run(
                maxRetries: 2,
                permissionAlertGrace: .milliseconds(5),
                postResumeSettle: .milliseconds(1),
                isAppActive: { true },
                watchResignActive: { _ in {} },
                waitUntilActive: {}
            ) {
                realErrorAttempts += 1
                throw TransportError.disconnected
            }
        }
        #expect(realErrorAttempts == 1)
    }

    @Test(
        "PairingPermissionRetry retries when alert arrives during grace, stops after maxRetries, and honors cancellation"
    )
    @MainActor
    func graceWindowExhaustionAndCancellation() async throws {
        // 1. Delayed willResignActive arriving inside permissionAlertGrace triggers a retry.
        var graceAttempts = 0
        var active = true
        var onResign: (@MainActor () -> Void)?
        let graceValue = try await PairingPermissionRetry.run(
            maxRetries: 1,
            permissionAlertGrace: .milliseconds(250),
            postResumeSettle: .milliseconds(1),
            isAppActive: { active },
            watchResignActive: { handler in
                onResign = handler
                return { onResign = nil }
            },
            waitUntilActive: { active = true }
        ) {
            graceAttempts += 1
            if graceAttempts == 1 {
                Task { @MainActor in
                    await Task.yield()
                    active = false
                    onResign?()
                }
                throw TransportError.disconnected
            }
            return "ok-after-grace"
        }
        #expect(graceValue == "ok-after-grace")
        #expect(graceAttempts == 2)

        // 2. Exhausting maxRetries rethrows after maxRetries + 1 attempts.
        var exhaustAttempts = 0
        await #expect(throws: TransportError.disconnected) {
            _ = try await PairingPermissionRetry.run(
                maxRetries: 2,
                permissionAlertGrace: .milliseconds(5),
                postResumeSettle: .milliseconds(1),
                isAppActive: { false },
                watchResignActive: { _ in {} },
                waitUntilActive: {}
            ) {
                exhaustAttempts += 1
                throw TransportError.disconnected
            }
        }
        #expect(exhaustAttempts == 3)

        // 3. Cancellation mid-retry surfaces CancellationError without extra attempts.
        var cancelAttempts = 0
        let cancelTask = Task { @MainActor in
            try await PairingPermissionRetry.run(
                maxRetries: 2,
                permissionAlertGrace: .seconds(2),
                postResumeSettle: .seconds(2),
                isAppActive: { true },
                watchResignActive: { _ in {} },
                waitUntilActive: {}
            ) {
                cancelAttempts += 1
                throw TransportError.disconnected
            }
        }
        try? await Task.sleep(for: .milliseconds(15))
        cancelTask.cancel()
        await #expect(throws: CancellationError.self) {
            _ = try await cancelTask.value
        }
        #expect(cancelAttempts == 1)
    }
}
