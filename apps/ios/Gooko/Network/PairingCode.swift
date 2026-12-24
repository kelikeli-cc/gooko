import CryptoKit
import Foundation

/// The 6 digits a computer shows for pairing and the address they are used at, as a person types them
/// (`src/shared/pairing-text.ts`).
public enum PairingCodeText {
    public static let digitCount = 6
    /// The port an address without one means.
    private static let defaultPort = 4801

    /// `482 917`: how the digits are shown, also while they are typed.
    public static func spaced(_ digits: String) -> String {
        digits.count > 3 ? "\(digits.prefix(3)) \(digits.dropFirst(3))" : digits
    }

    /// The digits typed so far, without the spaces or dashes between them; nil for any other text.
    public static func digits(in text: String) -> String? {
        let digits = text.precomposedStringWithCompatibilityMapping.filter { !$0.isWhitespace && $0 != "-" }
        return digits.utf8.allSatisfy { (48...57).contains($0) } && digits.count <= digitCount ? digits : nil
    }

    /// What the field holds after a change to `current`: a whole code pasted beside digits already there takes their
    /// place. Nil for anything that is no code.
    public static func digits(in text: String, replacing current: String) -> String? {
        if let typed = digits(in: text) { return typed }
        // The field is only written at its end.
        guard !current.isEmpty, text.hasPrefix(current), let pasted = digits(in: String(text.dropFirst(current.count))),
            pasted.count == digitCount
        else { return nil }
        return pasted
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

/// A server's half of the exchange for one code open there, with its proof that it has it (base64url).
public struct PairingOffer: Decodable, Equatable, Sendable {
    let share: String
    let proof: String
}

/// This device's side of pairing with a short code; `src/pairing-code.ts` says how it goes and why it is safe.
/// `fingerprint` is the certificate the connection showed: another one in between, like a wrong code, fails.
struct PairingCodeExchange {
    /// Short codes open at a time on one server. Every offer is a guess of whoever answers: more are not looked at.
    static let codesOpen = 3

    let first: ClientMessage
    private let exchange: CPace

    init(digits: String, fingerprint: String) throws {
        let sid = SymmetricKey(size: .bits128).withUnsafeBytes { Data($0) }
        exchange = try CPace(.initiator, Self.input(digits: digits, fingerprint: fingerprint, sid: sid))
        first = .pairCode(sid: Self.encode(sid), share: Self.encode(exchange.share))
    }

    static func input(digits: String, fingerprint: String, sid: Data) -> CPace.Input {
        CPace.Input(
            password: Data(digits.utf8),
            channel: CPace.lvCat(Data("gooko pairing device".utf8), Data("gooko pairing server \(fingerprint)".utf8)),
            sid: sid)
    }

    /// This device's proof once the server's is right; nil for another code or another certificate.
    func prove(_ offers: [PairingOffer]) -> String? {
        guard offers.count <= Self.codesOpen else { return nil }
        for offer in offers {
            guard let share = PairingLinkParser.decodeBase64URL(offer.share),
                let proof = PairingLinkParser.decodeBase64URL(offer.proof),
                let keys = try? exchange.finish(share)
            else { return nil }
            if keys.verify(proof) { return Self.encode(keys.tag) }
        }
        return nil
    }

    static func encode(_ data: Data) -> String {
        data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}
