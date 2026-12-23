import CryptoKit
import Foundation

/// The 8 digits a computer shows for pairing and the address they are used at, as a person types them
/// (`src/shared/pairing-text.ts`).
public enum PairingCodeText {
    public static let digitCount = 8
    /// The port an address without one means.
    private static let defaultPort = 4801

    /// `4829 1730`: how the digits are shown, also while they are typed.
    public static func spaced(_ digits: String) -> String {
        digits.count > 4 ? "\(digits.prefix(4)) \(digits.dropFirst(4))" : digits
    }

    /// The digits typed so far, without the spaces or dashes between them; nil for any other text.
    public static func digits(in text: String) -> String? {
        let digits = text.precomposedStringWithCompatibilityMapping.filter { !$0.isWhitespace && $0 != "-" }
        return digits.utf8.allSatisfy { (48...57).contains($0) } && digits.count <= digitCount ? digits : nil
    }

    /// `wss://192.168.1.20:4801` as a person would type it: `192.168.1.20`.
    public static func shortAddress(_ url: String) -> String {
        guard let components = URLComponents(string: url), let host = components.host else { return url }
        return components.port == defaultPort ? host : "\(host):\(components.port ?? 443)"
    }

    /// The server a typed address means (`host.local`, `192.168.1.20:4801`, `wss://…`); nil when it is none.
    public static func addressURL(_ text: String) -> String? {
        let typed = text.precomposedStringWithCompatibilityMapping.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !typed.isEmpty else { return nil }
        if typed.lowercased().hasPrefix("wss://") { return PairingLinkParser.normalizeServerURL(typed) }
        // A bare IPv6 address has no brackets to tell its port from it.
        if typed.filter({ $0 == ":" }).count > 1, !typed.hasPrefix("[") {
            return PairingLinkParser.formatServerURL(host: typed, port: defaultPort)
        }
        guard let url = PairingLinkParser.normalizeServerURL("wss://\(typed)") else { return nil }
        return URLComponents(string: url)?.port == nil ? "\(url):\(defaultPort)" : url
    }
}

/// A computer that says it is waiting to be paired (`src/pairing-beacon.ts`). Anyone on the network can say so: only
/// the exchange over the code tells the right one.
public struct NearbyServer: Identifiable, Equatable, Sendable {
    public let name: String
    public let url: String
    public var id: String { url }

    /// Only a Bonjour name: a beacon must not lead the app to an address of its choice elsewhere.
    public init?(name: String?, url: String?) {
        guard let url = url.flatMap(PairingLinkParser.normalizeServerURL),
            let components = URLComponents(string: url), components.port != nil,
            let host = components.host, host.hasSuffix(".local")
        else { return nil }
        let shown = String((name ?? "").unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) })
            .trimmingCharacters(in: .whitespaces)
        self.name = shown.isEmpty ? host : shown
        self.url = url
    }
}

/// This device's side of pairing with a short code; `src/pairing-code.ts` says how it goes and why it is safe.
/// `fingerprint` is the certificate the connection showed: another one in between, like a wrong code, fails.
struct PairingCodeExchange {
    let first: ClientMessage
    private let exchange: CPace

    init(digits: String, fingerprint: String) throws {
        let sid = SymmetricKey(size: .bits128).withUnsafeBytes { Data($0) }
        exchange = try CPace(.initiator, Self.input(digits: digits, fingerprint: fingerprint, sid: sid))
        first = .pairCode(slot: String(digits.prefix(1)), sid: Self.encode(sid), share: Self.encode(exchange.share))
    }

    static func input(digits: String, fingerprint: String, sid: Data) -> CPace.Input {
        CPace.Input(
            password: Data(digits.utf8),
            channel: CPace.lvCat(Data("gooko pairing device".utf8), Data("gooko pairing server \(fingerprint)".utf8)),
            sid: sid)
    }

    /// This device's proof once the server's is right; nil for another code or another certificate.
    func prove(share: String, proof: String) -> String? {
        guard let share = PairingLinkParser.decodeBase64URL(share),
            let proof = PairingLinkParser.decodeBase64URL(proof),
            let keys = try? exchange.finish(share), keys.verify(proof)
        else { return nil }
        return Self.encode(keys.tag)
    }

    static func encode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
