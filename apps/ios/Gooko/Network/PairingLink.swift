import Foundation

public struct PairingPayload: Codable, Sendable, Equatable {
    public let v: Int
    public let urls: [String]
    public let fp: String
    public let code: String

    public init(v: Int = 1, urls: [String], fp: String, code: String) {
        self.v = v
        self.urls = urls
        self.fp = fp
        self.code = code
    }
}

public struct SafePairingLink: Sendable, Equatable {
    public let link: String
    public let urls: [String]
    public let fp: String
    public let code: String

    public init(link: String, urls: [String], fp: String, code: String) {
        self.link = link
        self.urls = urls
        self.fp = fp
        self.code = code
    }
}

public enum DeepLink: Sendable, Equatable {
    case pair(SafePairingLink)
    case conversation(String)
}

public enum URLRouteKind: String, Sendable, Equatable {
    case local
    case tailscale
    case remote

    public var displayName: String {
        switch self {
        case .local: L10n.t("route.local")
        case .tailscale: L10n.t("route.tailscale")
        case .remote: L10n.t("route.remote")
        }
    }
}

public enum PairingLinkError: LocalizedError, Sendable, Equatable {
    case tooLong
    case invalidFormat
    case invalidBase64
    case unsupportedVersion(Int)
    case missingFingerprint
    case missingCode
    case noValidServerURLs

    public var errorDescription: String? {
        switch self {
        case .tooLong: L10n.t("error.pairing.tooLong")
        case .invalidFormat: L10n.t("error.pairing.invalidFormat")
        case .invalidBase64: L10n.t("error.pairing.invalidBase64")
        case .unsupportedVersion(let version): L10n.t("error.pairing.unsupportedVersion", version)
        case .missingFingerprint: L10n.t("error.pairing.missingFingerprint")
        case .missingCode: L10n.t("error.pairing.missingCode")
        case .noValidServerURLs: L10n.t("error.pairing.noValidUrls")
        }
    }
}

public enum PairingLinkParser {
    public static let maxLength = 8192

    /// Strictly parses `gooko://pair#<base64url JSON { v: 1, urls, fp, code }>` matching `src/pairing.ts`.
    public static func parse(_ raw: String) throws -> SafePairingLink {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.utf8.count <= maxLength else {
            throw PairingLinkError.tooLong
        }

        let prefix = "gooko://pair#"
        guard trimmed.hasPrefix(prefix) else {
            throw PairingLinkError.invalidFormat
        }
        let encoded = String(trimmed.dropFirst(prefix.count))
        guard !encoded.isEmpty,
            encoded.utf8.allSatisfy(isBase64URLByte)
        else {
            throw PairingLinkError.invalidFormat
        }

        guard let jsonData = decodeBase64URL(encoded) else {
            throw PairingLinkError.invalidBase64
        }

        let payload: PairingPayload
        do {
            payload = try JSONDecoder().decode(PairingPayload.self, from: jsonData)
        } catch {
            throw PairingLinkError.invalidFormat
        }

        guard payload.v == 1 else {
            throw PairingLinkError.unsupportedVersion(payload.v)
        }
        let normalizedFP = TLSFingerprint.normalized(payload.fp)
        guard !normalizedFP.isEmpty else {
            throw PairingLinkError.missingFingerprint
        }
        let trimmedCode = payload.code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedCode.isEmpty else {
            throw PairingLinkError.missingCode
        }

        let validURLs = deduplicatedValidURLs(payload.urls)
        guard !validURLs.isEmpty else {
            throw PairingLinkError.noValidServerURLs
        }

        return SafePairingLink(link: trimmed, urls: validURLs, fp: normalizedFP, code: trimmedCode)
    }

    public static func parseSafe(_ raw: String?) -> SafePairingLink? {
        guard let raw else { return nil }
        return try? parse(raw)
    }

    public static func parseDeepLink(_ url: URL) -> DeepLink? {
        let raw = url.absoluteString
        if let pairing = parseSafe(raw) {
            return .pair(pairing)
        }
        guard url.scheme?.lowercased() == "gooko" else { return nil }
        if url.host?.lowercased() == "conversation" {
            let id = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            if !id.isEmpty, id.utf8.count <= 200 {
                return .conversation(id)
            }
        }
        return nil
    }

    /// Formats a host/IP + port into a valid `wss://` origin, bracketing IPv6 literals automatically.
    public static func formatServerURL(host: String, port: Int) -> String? {
        let trimmed = host.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, (1...65535).contains(port) else { return nil }
        let formattedHost = trimmed.contains(":") && !trimmed.hasPrefix("[") ? "[\(trimmed)]" : trimmed
        return normalizeServerURL("wss://\(formattedHost):\(port)")
    }

    /// Validates and normalizes a `wss://host[:port]` origin (no credentials, path, query, or fragment).
    public static func normalizeServerURL(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let components = URLComponents(string: trimmed),
            components.scheme?.lowercased() == "wss",
            let host = components.host, !host.isEmpty,
            components.user == nil,
            components.password == nil,
            components.query == nil,
            components.fragment == nil,
            components.path.isEmpty || components.path == "/"
        else {
            return nil
        }

        let lowerHost = host.lowercased()
        let formattedHost = lowerHost.contains(":") && !lowerHost.hasPrefix("[") ? "[\(lowerHost)]" : lowerHost
        if let port = components.port {
            guard (1...65535).contains(port) else { return nil }
            return "wss://\(formattedHost):\(port)"
        }
        return "wss://\(formattedHost)"
    }

    public static func deduplicatedValidURLs(_ rawURLs: [String]) -> [String] {
        var seen = Set<String>()
        var result: [String] = []
        for raw in rawURLs {
            guard let normalized = normalizeServerURL(raw) else { continue }
            if seen.insert(normalized).inserted {
                result.append(normalized)
            }
        }
        return result
    }

    public static func routeKind(for urlString: String) -> URLRouteKind {
        guard let host = URLComponents(string: urlString)?.host?.lowercased() else {
            return .remote
        }
        if host == "localhost" || host == "127.0.0.1" || host == "::1" || host.hasSuffix(".local") {
            return .local
        }
        let octets = host.split(separator: ".").compactMap { Int($0) }
        if octets.count == 4, octets.allSatisfy({ (0...255).contains($0) }) {
            let a = octets[0]
            let b = octets[1]
            // Tailscale / Headscale CGNAT space: 100.64.0.0/10
            if a == 100 && (64...127).contains(b) {
                return .tailscale
            }
            // RFC 1918 private LAN ranges + loopback
            if a == 10 || a == 127 || (a == 192 && b == 168) || (a == 172 && (16...31).contains(b)) {
                return .local
            }
        }
        return .remote
    }

    private static func isBase64URLByte(_ byte: UInt8) -> Bool {
        (byte >= 65 && byte <= 90)  // A-Z
            || (byte >= 97 && byte <= 122)  // a-z
            || (byte >= 48 && byte <= 57)  // 0-9
            || byte == 45  // -
            || byte == 95  // _
    }

    private static func decodeBase64URL(_ encoded: String) -> Data? {
        var base64 =
            encoded
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let remainder = base64.count % 4
        if remainder == 1 {
            return nil
        }
        if remainder > 0 {
            base64.append(String(repeating: "=", count: 4 - remainder))
        }
        return Data(base64Encoded: base64)
    }
}
