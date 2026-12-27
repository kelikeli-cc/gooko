import Foundation
import OSLog
import Synchronization

/// Optional conversation subscription piggybacked onto `hello` to save 1 full RTT on reconnect.
public struct HelloSubscribe: Sendable, Encodable, Equatable {
    public let conversation: String
    public let since: SubscribeSince?

    public init(conversation: String, since: SubscribeSince? = nil) {
        self.conversation = conversation
        self.since = since
    }
}

/// Active pinned-TLS HTTPS endpoint and bearer token for native binary media & upload routes on `:4801`.
public struct HTTPSMediaTarget: Sendable, Equatable {
    public let baseURL: URL
    public let fingerprint: String
    public let token: String

    public init(baseURL: URL, fingerprint: String, token: String) {
        self.baseURL = baseURL
        self.fingerprint = fingerprint
        self.token = token
    }
}

private struct BinaryUploadResponse: Decodable {
    let file: FileObject?
    let error: WireError?
}

/// Session-level TLS pinning delegate shared by a pooled `URLSession`.
/// Every TLS handshake on this session must match its fingerprint or the challenge is cancelled,
/// so reused keep-alive / HTTP/2 connections inherit the verified pin without repeating TCP+TLS handshakes.
private final class PinnedSessionDelegate: NSObject, URLSessionDelegate, URLSessionTaskDelegate, @unchecked Sendable {
    private let pinDelegate: PinnedTLSDelegate

    init(fingerprint: String) {
        self.pinDelegate = PinnedTLSDelegate(.pinned(fingerprint))
        super.init()
    }

    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        pinDelegate.urlSession(session, didReceive: challenge, completionHandler: completionHandler)
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        pinDelegate.urlSession(session, task: task, didReceive: challenge, completionHandler: completionHandler)
    }
}

/// Lightweight per-task progress delegate that also forwards task-level TLS challenges defensively.
private final class TransferProgressDelegate: NSObject, URLSessionTaskDelegate, URLSessionDownloadDelegate,
    @unchecked Sendable
{
    private let pinDelegate: PinnedTLSDelegate
    private let expectedBytes: Int64
    private let onProgress: (@Sendable (Double) -> Void)?
    /// Touched only on the session's delegate queue, which is serial.
    private var reportedPercent = -1

    /// `expectedBytes`: about how much is to come, for an answer that does not say so itself.
    init(fingerprint: String, expectedBytes: Int64 = 0, onProgress: (@Sendable (Double) -> Void)? = nil) {
        self.pinDelegate = PinnedTLSDelegate(.pinned(fingerprint))
        self.expectedBytes = expectedBytes
        self.onProgress = onProgress
        super.init()
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        pinDelegate.urlSession(session, task: task, didReceive: challenge, completionHandler: completionHandler)
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        didSendBodyData bytesSent: Int64,
        totalBytesSent: Int64,
        totalBytesExpectedToSend: Int64
    ) {
        guard totalBytesExpectedToSend > 0 else { return }
        let ratio = min(0.95, max(0, Double(totalBytesSent) / Double(totalBytesExpectedToSend)))
        report(ratio)
    }

    func urlSession(
        _ session: URLSession,
        downloadTask: URLSessionDownloadTask,
        didWriteData bytesWritten: Int64,
        totalBytesWritten: Int64,
        totalBytesExpectedToWrite: Int64
    ) {
        let expected = totalBytesExpectedToWrite > 0 ? totalBytesExpectedToWrite : expectedBytes
        guard expected > 0 else { return }
        let ratio = min(0.99, max(0, Double(totalBytesWritten) / Double(expected)))
        report(ratio)
    }

    /// A large file is thousands of chunks: whoever listens hears of whole percents.
    private func report(_ ratio: Double) {
        let percent = Int(ratio * 100)
        guard percent != reportedPercent else { return }
        reportedPercent = percent
        onProgress?(ratio)
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        // Handled by the async download(for:delegate:) call.
    }
}

/// Pools long-lived ephemeral `URLSession`s keyed by `(normalizedFingerprint, profile)` so thumbnail grids and
/// media transfers reuse keep-alive / HTTP/2 connections instead of doing a fresh TCP+TLS handshake per request.
enum PinnedSessionPool {
    enum Profile: Hashable, Sendable {
        case media
        case transfer
    }

    private struct Key: Hashable {
        let fingerprint: String
        let profile: Profile
    }

    private struct State: @unchecked Sendable {
        var sessions: [Key: URLSession] = [:]
    }

    private static let state = Mutex(State())
    private static let logger = Logger(subsystem: AppIdentity.bundleID, category: "https")

    static func session(fingerprint: String, profile: Profile) -> URLSession {
        let normalized = TLSFingerprint.normalized(fingerprint)
        let key = Key(fingerprint: normalized, profile: profile)
        return state.withLock { store in
            if let existing = store.sessions[key] {
                return existing
            }
            // Evict any sessions belonging to an older server fingerprint when re-pairing.
            let staleKeys = store.sessions.keys.filter { $0.fingerprint != normalized }
            for stale in staleKeys {
                store.sessions.removeValue(forKey: stale)?.finishTasksAndInvalidate()
            }
            let config = URLSessionConfiguration.ephemeral
            config.waitsForConnectivity = false
            config.httpMaximumConnectionsPerHost = 6
            switch profile {
            case .media:
                config.timeoutIntervalForRequest = 30
                // The whole image, however slow the link; a stalled one ends with the request timeout above.
                config.timeoutIntervalForResource = 600
            case .transfer:
                config.timeoutIntervalForRequest = 60
                // The whole of a file, however large: one that stops moving is given up after the minute above.
                config.timeoutIntervalForResource = 6 * 3600
            }
            let delegate = PinnedSessionDelegate(fingerprint: normalized)
            let created = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
            store.sessions[key] = created
            logger.debug(
                "Created pooled pinned URLSession for profile \(String(describing: profile), privacy: .public)")
            return created
        }
    }

    static func reset() {
        let oldSessions: [URLSession] = state.withLock { store in
            let all = Array(store.sessions.values)
            store.sessions.removeAll()
            return all
        }
        for session in oldSessions {
            session.invalidateAndCancel()
        }
    }
}

/// Native binary HTTPS client on Gooko's pinned-TLS server (`/v1/files`, `/v1/fs`, `/v1/conversations/:id/files`).
public enum PinnedHTTPSClient {
    public static func isValidFileId(_ id: String) -> Bool {
        GookoURI.isValidFileId(id)
    }

    /// Invalidates all pooled HTTPS sessions (call on unpair or server fingerprint change).
    public static func resetSessions() {
        PinnedSessionPool.reset()
    }

    private static var acceptLanguageHeader: String {
        L10n.currentLanguage == .zhHans ? "zh-CN" : "en"
    }

    /// Downloads raw bytes from `GET /v1/files/<id>[?variant=thumb]`.
    public static func downloadFileBytes(target: HTTPSMediaTarget, id: String, thumb: Bool) async throws -> Data {
        guard isValidFileId(id) else {
            throw TransportError.requestFailed(L10n.t("error.media.invalidImageId"))
        }
        let query = thumb ? [URLQueryItem(name: "variant", value: "thumb")] : []
        return try await downloadMapped(
            target: target, path: "/v1/files/\(id)", query: query, profile: thumb ? .media : .transfer
        ) { status, _ in
            L10n.t("error.media.loadFailedHttp", status)
        }
    }

    /// Downloads raw bytes of a live host file from `GET /v1/fs?kind=file&path=<abs>` (used for unarchived live images).
    public static func downloadFsBytes(target: HTTPSMediaTarget, path: String) async throws -> Data {
        let query = [URLQueryItem(name: "kind", value: "file"), URLQueryItem(name: "path", value: path)]
        return try await downloadMapped(target: target, path: "/v1/fs", query: query, profile: .transfer) {
            status, body in
            (try? JSONDecoder().decode(BinaryUploadResponse.self, from: body))?.error?.message
                ?? L10n.t("error.media.loadFailedHttp", status)
        }
    }

    /// The bytes of a download as a view of its file: an original of any size takes up memory only where it is read.
    private static func downloadMapped(
        target: HTTPSMediaTarget, path: String, query: [URLQueryItem], profile: PinnedSessionPool.Profile,
        failure: (Int, Data) -> String
    ) async throws -> Data {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("gooko-\(UUID().uuidString)")
        // The view outlives the file's name.
        defer { try? FileManager.default.removeItem(at: file) }
        _ = try await downloadToDisk(
            target: target, path: path, query: query, to: file, profile: profile, onProgress: nil, failure: failure)
        return try Data(contentsOf: file, options: .mappedIfSafe)
    }

    /// Streams an immutable CAS blob (`GET /v1/files/<id>`) directly to disk with live progress, returning its Content-Type.
    public static func downloadFileToDisk(
        target: HTTPSMediaTarget,
        id: String,
        to destination: URL,
        onProgress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> String {
        guard isValidFileId(id) else {
            throw TransportError.requestFailed(L10n.t("error.media.invalidVideoId"))
        }
        let http = try await downloadToDisk(
            target: target, path: "/v1/files/\(id)", query: [], to: destination, onProgress: onProgress
        ) { status, body in
            (try? JSONDecoder().decode(BinaryUploadResponse.self, from: body))?.error?.message
                ?? L10n.t("error.media.loadFailedHttp", status)
        }
        return http.value(forHTTPHeaderField: "Content-Type") ?? "application/octet-stream"
    }

    /// Streams a live host file (`GET /v1/fs?kind=file&path=<abs>`) directly to disk with live progress.
    public static func downloadFsToDisk(
        target: HTTPSMediaTarget,
        path: String,
        to destination: URL,
        onProgress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> String {
        let http = try await downloadToDisk(
            target: target,
            path: "/v1/fs",
            query: [URLQueryItem(name: "kind", value: "file"), URLQueryItem(name: "path", value: path)],
            to: destination,
            onProgress: onProgress
        ) { status, body in
            (try? JSONDecoder().decode(BinaryUploadResponse.self, from: body))?.error?.message
                ?? L10n.t("error.media.loadFailedHttp", status)
        }
        return http.value(forHTTPHeaderField: "Content-Type") ?? "application/octet-stream"
    }

    /// What an export of the person's data would be: its file name, and how much the pictures and files in it take.
    public struct ExportOffer: Sendable, Equatable {
        public let name: String
        public let filesBytes: Int64
    }

    /// Asks what `GET /v1/export` would give; nil from a server that has no export.
    public static func exportOffer(target: HTTPSMediaTarget) async throws -> ExportOffer? {
        guard let url = requestURL(base: target.baseURL, path: "/v1/export", query: []) else {
            throw TransportError.invalidURL(target.baseURL.absoluteString)
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
        request.httpMethod = "HEAD"
        request.setValue("Bearer \(target.token)", forHTTPHeaderField: "Authorization")
        let session = PinnedSessionPool.session(fingerprint: target.fingerprint, profile: .media)
        let (_, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw TransportError.disconnected }
        if http.statusCode == 404 { return nil }
        guard (200..<300).contains(http.statusCode) else {
            throw TransportError.requestFailed(L10n.t("export.failedHttp", http.statusCode))
        }
        return ExportOffer(
            name: http.suggestedFilename ?? "gooko-export.zip",
            filesBytes: http.value(forHTTPHeaderField: "X-Gooko-Files-Bytes").flatMap(Int64.init) ?? 0)
    }

    /// Streams everything of the person's as one ZIP to disk. The server writes it as it goes and cannot say how large it
    /// gets, so progress is measured against `expectedBytes`; 0 when nobody knows, and then none is reported.
    public static func downloadExport(
        target: HTTPSMediaTarget,
        withFiles: Bool,
        expectedBytes: Int64,
        to destination: URL,
        onProgress: (@Sendable (Double) -> Void)? = nil
    ) async throws {
        _ = try await downloadToDisk(
            target: target, path: "/v1/export", query: withFiles ? [] : [URLQueryItem(name: "files", value: "0")],
            to: destination, expectedBytes: expectedBytes, onProgress: onProgress
        ) { status, body in
            (try? JSONDecoder().decode(BinaryUploadResponse.self, from: body))?.error?.message
                ?? L10n.t("export.failedHttp", status)
        }
    }

    public struct HostDirEntry: Codable, Sendable, Equatable {
        public let name: String
        public let kind: String
        public let size: Int
        public let mtimeMs: Double
        public let mediaType: String
        public var isDirectory: Bool { kind == "dir" }
    }

    public struct HostDirListing: Codable, Sendable, Equatable {
        public let path: String
        public let entries: [HostDirEntry]
        public let truncated: Bool
    }

    /// Lists a host directory via `GET /v1/fs?kind=dir&path=<abs>` over pinned TLS (non-recursive, max 500 entries).
    public static func listDirectory(target: HTTPSMediaTarget, path: String) async throws -> HostDirListing {
        guard
            let url = requestURL(
                base: target.baseURL,
                path: "/v1/fs",
                query: [URLQueryItem(name: "kind", value: "dir"), URLQueryItem(name: "path", value: path)]
            )
        else {
            throw TransportError.invalidURL(target.baseURL.absoluteString)
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
        request.httpMethod = "GET"
        request.setValue("Bearer \(target.token)", forHTTPHeaderField: "Authorization")
        request.setValue(acceptLanguageHeader, forHTTPHeaderField: "Accept-Language")
        let session = PinnedSessionPool.session(fingerprint: target.fingerprint, profile: .media)
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw TransportError.disconnected
        }
        guard (200..<300).contains(http.statusCode) else {
            let msg =
                (try? JSONDecoder().decode(BinaryUploadResponse.self, from: data))?.error?.message
                ?? L10n.t("error.media.loadFailedHttp", http.statusCode)
            throw TransportError.requestFailed(msg)
        }
        return try JSONDecoder().decode(HostDirListing.self, from: data)
    }

    static func requestURL(base: URL, path: String, query: [URLQueryItem]) -> URL? {
        var comps = URLComponents(url: base, resolvingAgainstBaseURL: false)
        comps?.path = path
        if !query.isEmpty {
            comps?.queryItems = query
            // `URLComponents` leaves `+` as is, and the server reads a query `+` as a space (`/x/C++.pdf`).
            let encoded = comps?.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
            comps?.percentEncodedQuery = encoded
        }
        return comps?.url
    }

    private static func downloadToDisk(
        target: HTTPSMediaTarget,
        path: String,
        query: [URLQueryItem],
        to destination: URL,
        profile: PinnedSessionPool.Profile = .transfer,
        expectedBytes: Int64 = 0,
        onProgress: (@Sendable (Double) -> Void)?,
        failure: (Int, Data) -> String
    ) async throws -> HTTPURLResponse {
        guard let url = requestURL(base: target.baseURL, path: path, query: query) else {
            throw TransportError.invalidURL(target.baseURL.absoluteString)
        }
        var req = URLRequest(
            url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: profile == .media ? 30 : 180)
        req.httpMethod = "GET"
        req.setValue("Bearer \(target.token)", forHTTPHeaderField: "Authorization")
        req.setValue(acceptLanguageHeader, forHTTPHeaderField: "Accept-Language")

        let session = PinnedSessionPool.session(fingerprint: target.fingerprint, profile: profile)
        let progressDelegate = onProgress.map {
            TransferProgressDelegate(fingerprint: target.fingerprint, expectedBytes: expectedBytes, onProgress: $0)
        }
        let (tempURL, response) = try await session.download(for: req, delegate: progressDelegate)
        var moved = false
        defer {
            if !moved { try? FileManager.default.removeItem(at: tempURL) }
        }
        guard let http = response as? HTTPURLResponse else {
            throw TransportError.disconnected
        }
        guard (200..<300).contains(http.statusCode) else {
            let body = (try? Data(contentsOf: tempURL)) ?? Data()
            throw TransportError.requestFailed(failure(http.statusCode, body))
        }
        let fm = FileManager.default
        try? fm.removeItem(at: destination)
        try fm.moveItem(at: tempURL, to: destination)
        moved = true
        onProgress?(1.0)
        return http
    }

    /// Uploads raw binary data via `POST /v1/files` (zero Base64 bloat) with byte-level progress.
    public static func uploadFile(
        target: HTTPSMediaTarget,
        conversation: String,
        data: Data,
        name: String,
        mimeType: String,
        purpose: String? = nil,
        onProgress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> FileObject {
        let req = try buildUploadRequest(
            target: target, conversation: conversation, name: name, mimeType: mimeType, purpose: purpose)
        let session = PinnedSessionPool.session(fingerprint: target.fingerprint, profile: .transfer)
        let progressDelegate = onProgress.map {
            TransferProgressDelegate(fingerprint: target.fingerprint, onProgress: $0)
        }
        let (body, response) = try await session.upload(for: req, from: data, delegate: progressDelegate)
        return try parseUploadResponse(body: body, response: response, onProgress: onProgress)
    }

    /// Uploads a local file directly from disk via `POST /v1/files` (streams without buffering multi-hundred-MB videos in RAM).
    public static func uploadFile(
        target: HTTPSMediaTarget,
        conversation: String,
        fileURL: URL,
        name: String,
        mimeType: String,
        purpose: String? = nil,
        onProgress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> FileObject {
        let req = try buildUploadRequest(
            target: target, conversation: conversation, name: name, mimeType: mimeType, purpose: purpose)
        let session = PinnedSessionPool.session(fingerprint: target.fingerprint, profile: .transfer)
        let progressDelegate = onProgress.map {
            TransferProgressDelegate(fingerprint: target.fingerprint, onProgress: $0)
        }
        let (body, response) = try await session.upload(for: req, fromFile: fileURL, delegate: progressDelegate)
        return try parseUploadResponse(body: body, response: response, onProgress: onProgress)
    }

    static func buildUploadRequest(
        target: HTTPSMediaTarget,
        conversation: String,
        name: String,
        mimeType: String,
        purpose: String? = nil
    ) throws -> URLRequest {
        var comps = URLComponents(url: target.baseURL, resolvingAgainstBaseURL: false)
        comps?.path = "/v1/files"
        guard let url = comps?.url else {
            throw TransportError.invalidURL(target.baseURL.absoluteString)
        }
        var req = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 300)
        req.httpMethod = "POST"
        req.setValue("Bearer \(target.token)", forHTTPHeaderField: "Authorization")
        req.setValue(acceptLanguageHeader, forHTTPHeaderField: "Accept-Language")
        req.setValue(mimeType.isEmpty ? "application/octet-stream" : mimeType, forHTTPHeaderField: "Content-Type")
        req.setValue(conversation, forHTTPHeaderField: "X-Gooko-Conversation")
        let encodedName = name.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? "attachment"
        req.setValue(encodedName, forHTTPHeaderField: "X-Gooko-Filename")
        if let purpose, purpose == "avatar" || purpose == "attachment" {
            req.setValue(purpose, forHTTPHeaderField: "X-Gooko-Purpose")
        }
        return req
    }

    private static func parseUploadResponse(
        body: Data,
        response: URLResponse,
        onProgress: (@Sendable (Double) -> Void)?
    ) throws -> FileObject {
        guard let http = response as? HTTPURLResponse else {
            throw TransportError.disconnected
        }
        guard (200..<300).contains(http.statusCode) else {
            let parsed = try? JSONDecoder().decode(BinaryUploadResponse.self, from: body)
            throw TransportError.requestFailed(
                parsed?.error?.message ?? L10n.t("error.media.uploadFailedHttp", http.statusCode))
        }
        let parsed = try JSONDecoder().decode(BinaryUploadResponse.self, from: body)
        guard let file = parsed.file else {
            throw TransportError.requestFailed(parsed.error?.message ?? L10n.t("error.media.uploadInvalidResponse"))
        }
        onProgress?(1.0)
        return file
    }
}
