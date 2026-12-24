import CryptoKit
import Foundation
import Synchronization
import Testing

@testable import Gooko

/// Reads `test/fixtures/cpace.json`, which holds the server's side to the same numbers (`test/cpace.test.ts`).
private struct Vectors: Decodable {
    struct Draft: Decodable {
        let password, channel, sid, generator, scalarA, shareA, dataA, scalarB, shareB, dataB, key: String
    }
    struct Points: Decodable {
        struct Point: Decodable { let point, result: String }
        let scalar: String
        let results: [Point]
    }
    struct Generator: Decodable { let password, channel, sid, generator: String }
    struct Pairing: Decodable {
        let digits, fingerprint, sid, deviceScalar, deviceShare, deviceProof, serverScalar, serverShare: String
        let serverProof: String
    }
    let draft: Draft
    let points: Points
    let generators: [Generator]
    let pairing: Pairing

    static func load() throws -> Vectors {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../test/fixtures/cpace.json")
        return try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: file))
    }
}

private func bytes(_ hex: String) -> Data {
    let digits = Array(hex.utf8)
    return Data(
        stride(from: 0, to: digits.count, by: 2).map {
            UInt8(String(decoding: digits[$0..<$0 + 2], as: UTF8.self), radix: 16)!
        })
}

private func scalar(_ hex: String) throws -> Curve25519.KeyAgreement.PrivateKey {
    try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: bytes(hex))
}

@Suite("Short pairing code: key exchange")
struct CPaceTests {
    @Test("Reaches the draft's shares and key")
    func draftVector() throws {
        let v = try Vectors.load().draft
        let input = CPace.Input(password: bytes(v.password), channel: bytes(v.channel), sid: bytes(v.sid))
        #expect(CPace.generator(input) == bytes(v.generator))
        let a = try CPace(.initiator, input, scalar: scalar(v.scalarA))
        let b = try CPace(.responder, input, scalar: scalar(v.scalarB))
        #expect(a.share == bytes(v.shareA))
        #expect(b.share == bytes(v.shareB))
        let ad = (bytes(v.dataA), bytes(v.dataB))
        let (first, second) = (try a.finish(b.share, ad: ad), try b.finish(a.share, ad: ad))
        #expect(first.key == bytes(v.key))
        #expect(second.key == bytes(v.key))
        #expect(first.verify(second.tag) && second.verify(first.tag))
        #expect(!first.verify(first.tag), "a proof played back to its sender")
    }

    @Test("Refuses every share that forces the result, and clears the top bit of the others")
    func lowOrderPoints() throws {
        let points = try Vectors.load().points
        for entry in points.results {
            let result = try? CPace.x25519(scalar(points.scalar), bytes(entry.point))
            let expected = bytes(entry.result)
            #expect(result == (expected.contains { $0 != 0 } ? expected : nil), "\(entry.point)")
        }
    }

    @Test("Maps codes to the same curve points as the server")
    func generators() throws {
        for v in try Vectors.load().generators {
            let input = CPace.Input(password: bytes(v.password), channel: bytes(v.channel), sid: bytes(v.sid))
            #expect(CPace.generator(input) == bytes(v.generator))
        }
    }

    @Test("Feeds the exchange the code and certificate the way the server does")
    func pairingTranscript() throws {
        let v = try Vectors.load().pairing
        let input = PairingCodeExchange.input(digits: v.digits, fingerprint: v.fingerprint, sid: bytes(v.sid))
        let device = try CPace(.initiator, input, scalar: scalar(v.deviceScalar))
        #expect(device.share == bytes(v.deviceShare))
        let keys = try device.finish(bytes(v.serverShare))
        #expect(keys.verify(bytes(v.serverProof)))
        #expect(keys.tag == bytes(v.deviceProof))
    }
}

/// Stands in for a server with a certificate and a code of its own; what it says instead can be set.
private final class FakeServer: WebSocketDialer, WebSocketHandle, Sendable {
    let url = "wss://host.local:4801"
    let closeCode = 1000
    private let shown: String
    private let known: (digits: String, fingerprint: String)
    private let instead: String?
    private let state = Mutex((sent: [[String: String]](), answers: [String]()))

    init(shown: String, digits: String, fingerprint: String, instead: String? = nil) {
        self.shown = shown
        self.known = (digits, fingerprint)
        self.instead = instead
    }

    var sent: [[String: String]] { state.withLock { $0.sent } }

    func dial(url: String, fingerprint: String, timeout: Duration) async throws -> any WebSocketHandle { self }
    func dialUnverified(
        url: String, timeout: Duration
    ) async throws -> (socket: any WebSocketHandle, fingerprint: String) { (self, shown) }

    func send(text: String) async throws {
        let message = try JSONDecoder().decode([String: String].self, from: Data(text.utf8))
        let answer = try instead ?? answer(message)
        state.withLock {
            $0.sent.append(message)
            $0.answers.append(answer)
        }
    }

    private func answer(_ message: [String: String]) throws -> String {
        guard message["t"] == "pair_code" else { return #"{"t":"paired","deviceId":"d1","token":"abc"}"# }
        let input = PairingCodeExchange.input(
            digits: known.digits, fingerprint: known.fingerprint,
            sid: try #require(PairingLinkParser.decodeBase64URL(message["sid"] ?? "")))
        let exchange = try CPace(.responder, input)
        let keys = try exchange.finish(try #require(PairingLinkParser.decodeBase64URL(message["share"] ?? "")))
        let (share, proof) = (PairingCodeExchange.encode(exchange.share), PairingCodeExchange.encode(keys.tag))
        return #"{"t":"pair_share","offers":[{"share":"\#(share)","proof":"\#(proof)"}]}"#
    }

    func receiveText() async throws -> String {
        while true {
            if let next = state.withLock({ $0.answers.isEmpty ? nil : $0.answers.removeFirst() }) { return next }
            try await Task.sleep(for: .milliseconds(5))
        }
    }
    func sendPing(timeout: Duration) async throws -> Duration { .zero }
    func close(code: URLSessionWebSocketTask.CloseCode) {}
}

@Suite("Short pairing code: pairing")
struct PairingCodeConnectionTests {
    private func pair(_ server: FakeServer) async throws -> StoredPairing {
        try await GookoConnection(dialer: server).pair(digits: "482917", at: server.url, deviceName: "Phone")
    }

    @Test("Keeps the certificate the server proved")
    func pairs() async throws {
        let stored = try await pair(FakeServer(shown: "AA:BB", digits: "482917", fingerprint: "AA:BB"))
        #expect(stored.fp == "AA:BB")
        #expect(stored.token == "abc")
        #expect(stored.urls == ["wss://host.local:4801"])
    }

    @Test(
        "Refuses, and tells nothing about this phone to, a server that did not prove the code",
        arguments: [
            FakeServer(shown: "AA:BB", digits: "482918", fingerprint: "AA:BB"),
            // Someone in between: their certificate, the real server's answers.
            FakeServer(shown: "CC:DD", digits: "482917", fingerprint: "AA:BB"),
            // One that skips the exchange.
            FakeServer(
                shown: "CC:DD", digits: "", fingerprint: "",
                instead: #"{"t":"paired","deviceId":"d1","token":"abc"}"#),
        ])
    fileprivate func refuses(_ server: FakeServer) async throws {
        await #expect(throws: TransportError.pairingFailed("unknown")) { try await pair(server) }
        #expect(server.sent.count == 1)
        #expect(server.sent.allSatisfy { $0["name"] == nil })
    }
}

@Suite("Short pairing code: several codes open on the server")
struct PairingOffersTests {
    /// What a server with these codes open answers.
    private func offers(_ codes: [String], to first: ClientMessage) throws -> [PairingOffer] {
        guard case .pairCode(let sid, let share) = first else { return [] }
        let theirs = try #require(PairingLinkParser.decodeBase64URL(share))
        return try codes.map { digits in
            let input = PairingCodeExchange.input(
                digits: digits, fingerprint: "AA:01", sid: try #require(PairingLinkParser.decodeBase64URL(sid)))
            let exchange = try CPace(.responder, input)
            return PairingOffer(
                share: PairingCodeExchange.encode(exchange.share),
                proof: PairingCodeExchange.encode(try exchange.finish(theirs).tag))
        }
    }

    @Test("Finds the one typed here, and looks at no more answers than a server can have codes")
    func severalOffers() throws {
        func proof(_ codes: [String]) throws -> String? {
            let device = try PairingCodeExchange(digits: "482917", fingerprint: "AA:01")
            return device.prove(try offers(codes, to: device.first))
        }
        #expect(try proof(["000001", "000002", "482917"]) != nil)
        #expect(try proof(["000001", "000002"]) == nil)
        #expect(try proof(["000001", "000002", "000003", "482917"]) == nil)
    }
}

@Suite("Short pairing code: the certificate learned")
struct LearnedCertificateTests {
    @Test("A second connection of the dial cannot swap the certificate the exchange proves")
    func firstCertificateOnly() {
        let learn = PinnedTLSDelegate.Expectation.learn
        #expect(learn.takes("AA:01", first: nil))
        #expect(learn.takes("AA:01", first: "AA:01"))
        #expect(!learn.takes("BB:02", first: "AA:01"))
    }
}

@Suite("Short pairing code: what is typed")
struct PairingCodeTextTests {
    @Test("Reads the digits however they are spaced, and nothing else as digits")
    func digits() {
        #expect(PairingCodeText.digits(in: "482 917") == "482917")
        #expect(PairingCodeText.digits(in: "４８２-91") == "48291")
        #expect(PairingCodeText.digits(in: "4829173") == nil)
        #expect(PairingCodeText.digits(in: "ABCD2345") == nil)
    }

    @Test("A whole code pasted beside digits already there takes their place")
    func pastedCode() {
        #expect(PairingCodeText.digits(in: "4829", replacing: "482") == "4829")
        #expect(PairingCodeText.digits(in: "123456654 321", replacing: "123456") == "654321")
        #expect(PairingCodeText.digits(in: "123654321", replacing: "123") == "654321")
        #expect(PairingCodeText.digits(in: "1234567", replacing: "123456") == nil)
    }

    @Test("Only a refused code has to be typed anew")
    func refusedCode() {
        #expect(["unknown", "used", "expired", "locked"].allSatisfy { TransportError.pairingFailed($0).refusesCode })
        #expect(!TransportError.pairingFailed("rate_limited").refusesCode)
        #expect(!TransportError.handshakeTimeout(url: "wss://host.local:4801").refusesCode)
    }

    @Test(
        "Finds the server an address means",
        arguments: [
            ("192.168.1.20", "wss://192.168.1.20:4801"), ("host.local:5000", "wss://host.local:5000"),
            ("wss://gooko.example.com", "wss://gooko.example.com"), ("fe80::1", "wss://[fe80::1]:4801"),
            ("gooko.example.com:443", "wss://gooko.example.com:443"),
        ])
    func addresses(typed: String, url: String) {
        #expect(PairingCodeText.addressURL(typed) == url)
    }

    @Test("Refuses what is no server address", arguments: ["", "a b", "https://example.com", "me@example.com", "x/y"])
    func badAddresses(typed: String) {
        #expect(PairingCodeText.addressURL(typed) == nil)
    }

    @Test("A beacon leads only to a name on this network")
    func beacons() {
        #expect(NearbyServer(name: "Studio", url: "wss://host.local:4801")?.name == "Studio")
        #expect(NearbyServer(name: "Studio", url: "wss://evil.example.com:4801") == nil)
        #expect(NearbyServer(name: "Studio", url: "ws://host.local:4801") == nil)
        #expect(NearbyServer(name: nil, url: "wss://host.local:4801")?.name == "host.local")
    }
}
