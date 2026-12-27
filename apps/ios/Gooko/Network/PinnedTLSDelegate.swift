import CryptoKit
import Foundation
import Security
import Synchronization

public enum TLSFingerprint {
    /// Computes uppercase colon-separated SHA-256 hex of raw DER bytes, matching Node's `X509Certificate.fingerprint256`.
    public static func sha256ColonHex(for derData: Data) -> String {
        let digest = SHA256.hash(data: derData)
        return digest.map { String(format: "%02X", $0) }.joined(separator: ":")
    }

    public static func normalized(_ raw: String) -> String {
        raw.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
    }

    /// Constant-time UTF-8 string comparison to avoid timing leaks during pin checks.
    public static func constantTimeEquals(_ lhs: String, _ rhs: String) -> Bool {
        let a = Array(lhs.utf8)
        let b = Array(rhs.utf8)
        guard a.count == b.count else { return false }
        var diff: UInt8 = 0
        for i in 0..<a.count {
            diff |= a[i] ^ b[i]
        }
        return diff == 0
    }

    /// The security code as the desktop app shows it beside the pairing QR (`A1:B2:C3:D4 … 9E:F0`), so the two can be
    /// compared at a glance (apps/desktop/src/pairing.ts shortFingerprint).
    public static func shortDisplay(_ fp: String) -> String {
        let parts = normalized(fp).split(separator: ":")
        guard parts.count > 6 else { return normalized(fp) }
        return "\(parts.prefix(4).joined(separator: ":")) … \(parts.suffix(2).joined(separator: ":"))"
    }
}

public enum TransportError: LocalizedError, Sendable, Equatable {
    case invalidURL(String)
    case fingerprintMismatch(url: String, presented: String?)
    case handshakeTimeout(url: String)
    case closedBeforeOpen(url: String, reason: String)
    case pairingFailed(String)
    case requestFailed(String)
    case requestTimeout(method: RpcMethod)
    case revoked
    case unauthorized
    case disconnected
    case noAddresses

    /// The server refused the pairing code itself: the same digits will not do, unlike after a server that did not answer.
    var refusesCode: Bool {
        guard case .pairingFailed(let reason) = self else { return false }
        return ["unknown", "used", "expired", "locked"].contains(reason)
    }

    public var errorDescription: String? {
        switch self {
        case .invalidURL(let url): L10n.t("error.transport.invalidUrl", url)
        case .fingerprintMismatch: L10n.t("error.transport.fingerprintMismatch")
        case .handshakeTimeout(let url): L10n.t("error.transport.handshakeTimeout", url)
        case .closedBeforeOpen(let url, let reason): L10n.t("error.transport.closedBeforeOpen", url, reason)
        case .pairingFailed(let reason):
            // The server's reasons (src/server-pairing.ts), each with what to do.
            switch reason {
            case "unknown": L10n.t("error.pairing.unknown")
            case "used": L10n.t("error.pairing.used")
            case "expired": L10n.t("error.pairing.expired")
            case "locked": L10n.t("error.pairing.locked")
            case "rate_limited": L10n.t("error.pairing.rateLimited")
            default: L10n.t("error.transport.pairingFailed", reason)
            }
        case .requestFailed(let reason): reason
        case .requestTimeout(let method):
            L10n.t(method.readsOnly ? "error.transport.requestTimeout" : "error.transport.requestTimeoutChange")
        case .revoked: L10n.t("error.transport.revoked")
        case .unauthorized: L10n.t("error.transport.unauthorized")
        case .disconnected: L10n.t("error.transport.disconnected")
        case .noAddresses: L10n.t("error.transport.noAddresses")
        }
    }
}

/// Per-dial URLSession delegate pinned to one leaf certificate DER SHA-256 fingerprint.
/// Using a fresh ephemeral `URLSession` per dial prevents TLS 1.3 session ticket resumption
/// from bypassing `didReceive challenge:` while still cleanly releasing delegates via `finishTasksAndInvalidate()`.
public final class PinnedTLSDelegate: NSObject, URLSessionDelegate, URLSessionWebSocketDelegate, Sendable {
    public enum Expectation: Sendable {
        case pinned(String)
        /// Any certificate opens, and `presentedFingerprint` says which: only for pairing with a short code, whose
        /// exchange then proves it.
        case learn

        /// Whether a connection may show this certificate. A dial can open a second connection (a redirect, a retry):
        /// learning, only the first certificate counts, or the exchange could prove another than the socket's.
        func takes(_ presented: String, first: String?) -> Bool {
            switch self {
            case .pinned(let fingerprint):
                TLSFingerprint.constantTimeEquals(presented, TLSFingerprint.normalized(fingerprint))
            case .learn: first == nil || first == presented
            }
        }
    }

    private let expected: Expectation

    private struct DialState {
        var openContinuation: CheckedContinuation<Void, Error>?
        var earlyResult: Result<Void, Error>?
        /// Set once a certificate was taken.
        var presented: String?
        var mismatchedPresented: String??
        var observedCloseCode: Int = 0
    }

    private let state = Mutex(DialState())

    public init(_ expected: Expectation) {
        self.expected = expected
        super.init()
    }

    public var observedCloseCode: Int {
        state.withLock { $0.observedCloseCode }
    }

    /// The certificate the connection was opened with.
    public var presentedFingerprint: String? {
        state.withLock { $0.presented }
    }

    /// Registers the handshake waiter safely even if cancellation or completion already occurred.
    public func registerOpenWaiter(_ continuation: CheckedContinuation<Void, Error>) {
        let immediate: Result<Void, Error>? = state.withLock { s in
            if let early = s.earlyResult {
                return early
            }
            s.openContinuation = continuation
            return nil
        }
        if let immediate {
            continuation.resume(with: immediate)
        }
    }

    public func cancelOpenWaiter(error: Error) {
        let cont: CheckedContinuation<Void, Error>? = state.withLock { s in
            if s.earlyResult == nil {
                s.earlyResult = .failure(error)
            }
            let pending = s.openContinuation
            s.openContinuation = nil
            return pending
        }
        cont?.resume(throwing: error)
    }

    public func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        handleChallenge(challenge, completionHandler: completionHandler)
    }

    public func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        handleChallenge(challenge, completionHandler: completionHandler)
    }

    private func handleChallenge(
        _ challenge: URLAuthenticationChallenge,
        completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
            let trust = challenge.protectionSpace.serverTrust,
            let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
            let leaf = chain.first
        else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }

        let der = SecCertificateCopyData(leaf) as Data
        let presented = TLSFingerprint.sha256ColonHex(for: der)
        let taken = state.withLock { s in
            guard expected.takes(presented, first: s.presented) else { return false }
            s.presented = presented
            return true
        }
        if taken {
            // Pinning replaces CA/hostname verification: the TLS handshake proves key possession.
            completionHandler(.useCredential, URLCredential(trust: trust))
        } else {
            state.withLock { $0.mismatchedPresented = .some(presented) }
            completionHandler(.cancelAuthenticationChallenge, nil)
        }
    }

    /// The server redirects nowhere, and what was checked is this address's certificate.
    public func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }

    public func urlSession(
        _ session: URLSession,
        webSocketTask: URLSessionWebSocketTask,
        didOpenWithProtocol protocolName: String?
    ) {
        let url = webSocketTask.originalRequest?.url?.absoluteString ?? "unknown"
        let (cont, verified): (CheckedContinuation<Void, Error>?, Bool) = state.withLock { s in
            let v = s.presented != nil
            if s.earlyResult == nil {
                s.earlyResult =
                    v
                    ? .success(())
                    : .failure(TransportError.closedBeforeOpen(url: url, reason: "TLS pin not verified"))
            }
            let pending = s.openContinuation
            s.openContinuation = nil
            return (pending, v)
        }
        guard let cont else {
            if !verified {
                webSocketTask.cancel(with: .policyViolation, reason: nil)
            }
            return
        }
        if verified {
            cont.resume()
        } else {
            webSocketTask.cancel(with: .policyViolation, reason: nil)
            cont.resume(throwing: TransportError.closedBeforeOpen(url: url, reason: "TLS pin not verified"))
        }
    }

    public func urlSession(
        _ session: URLSession,
        webSocketTask: URLSessionWebSocketTask,
        didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
        reason: Data?
    ) {
        state.withLock { s in
            if closeCode != .invalid {
                s.observedCloseCode = closeCode.rawValue
            }
        }
    }

    public func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        didCompleteWithError error: Error?
    ) {
        let url = task.originalRequest?.url?.absoluteString ?? "unknown"
        let (cont, resolvedError): (CheckedContinuation<Void, Error>?, Error) = state.withLock { s in
            let finalErr: Error
            if let mismatch = s.mismatchedPresented {
                finalErr = TransportError.fingerprintMismatch(url: url, presented: mismatch)
            } else if let error {
                finalErr = error
            } else {
                finalErr = TransportError.closedBeforeOpen(url: url, reason: "completed without open")
            }
            if s.earlyResult == nil {
                s.earlyResult = .failure(finalErr)
            }
            let pending = s.openContinuation
            s.openContinuation = nil
            return (pending, finalErr)
        }
        cont?.resume(throwing: resolvedError)
    }
}
