import Foundation
import Network
import Synchronization
import os

// MARK: - Duration Helper

extension Duration {
    var totalMilliseconds: Int {
        let secs = Double(components.seconds) + Double(components.attoseconds) / 1e18
        return max(1, Int((secs * 1000).rounded()))
    }
}

// MARK: - Injectable WebSocket Abstractions

public protocol WebSocketHandle: Sendable {
    var url: String { get }
    var closeCode: Int { get }
    func send(text: String) async throws
    func receiveText() async throws -> String
    func sendPing(timeout: Duration) async throws -> Duration
    func close(code: URLSessionWebSocketTask.CloseCode)
}

public protocol WebSocketDialer: Sendable {
    func dial(url: String, fingerprint: String, timeout: Duration) async throws -> any WebSocketHandle
}

// MARK: - Live URLSession WebSocket Handle

public final class URLSessionWebSocketHandle: WebSocketHandle, @unchecked Sendable {
    public let url: String
    private let session: URLSession
    private let delegate: PinnedTLSDelegate
    private let task: URLSessionWebSocketTask

    public init(url: String, session: URLSession, delegate: PinnedTLSDelegate, task: URLSessionWebSocketTask) {
        self.url = url
        self.session = session
        self.delegate = delegate
        self.task = task
    }

    public var closeCode: Int {
        let observed = delegate.observedCloseCode
        return observed != 0 ? observed : task.closeCode.rawValue
    }

    public func send(text: String) async throws {
        try await task.send(.string(text))
    }

    public func receiveText() async throws -> String {
        let message = try await task.receive()
        switch message {
        case .string(let text):
            return text
        case .data(let data):
            guard let text = String(data: data, encoding: .utf8) else {
                throw TransportError.disconnected
            }
            return text
        @unknown default:
            throw TransportError.disconnected
        }
    }

    /// Sends a WebSocket Ping bounded strictly by `timeout` even on half-open TCP sockets.
    public func sendPing(timeout: Duration) async throws -> Duration {
        let started = ContinuousClock.now
        let pending = Mutex<CheckedContinuation<Void, Error>?>(nil)
        let resolved = Mutex<Bool>(false)

        try await withThrowingTaskGroup(of: Void.self) { group in
            group.addTask { [task] in
                try await withTaskCancellationHandler {
                    try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
                        let alreadyDone = resolved.withLock { done -> Bool in
                            if done { return true }
                            pending.withLock { $0 = cont }
                            return false
                        }
                        if alreadyDone {
                            cont.resume(throwing: CancellationError())
                            return
                        }
                        task.sendPing { error in
                            let taken: CheckedContinuation<Void, Error>? = resolved.withLock { done in
                                guard !done else { return nil }
                                done = true
                                return pending.withLock { c in
                                    let existing = c
                                    c = nil
                                    return existing
                                }
                            }
                            if let error {
                                taken?.resume(throwing: error)
                            } else {
                                taken?.resume()
                            }
                        }
                    }
                } onCancel: {
                    let taken: CheckedContinuation<Void, Error>? = resolved.withLock { done in
                        guard !done else { return nil }
                        done = true
                        return pending.withLock { c in
                            let existing = c
                            c = nil
                            return existing
                        }
                    }
                    taken?.resume(throwing: CancellationError())
                }
            }
            group.addTask {
                try await Task.sleep(for: timeout)
                throw TransportError.handshakeTimeout(url: self.url)
            }
            _ = try await group.next()
            group.cancelAll()
        }
        return started.duration(to: .now)
    }

    public func close(code: URLSessionWebSocketTask.CloseCode = .goingAway) {
        task.cancel(with: code, reason: nil)
        session.finishTasksAndInvalidate()
    }
}

/// Uses a fresh ephemeral `URLSession` per dial so TLS 1.3 session tickets can never skip
/// `didReceive challenge:` pin verification, and always invalidates the session on failure or close.
public struct PinnedWebSocketDialer: WebSocketDialer, Sendable {
    public static let maxMessageSize = 16 * 1024 * 1024

    public init() {}

    public func dial(url: String, fingerprint: String, timeout: Duration) async throws -> any WebSocketHandle {
        try Task.checkCancellation()
        guard let parsedURL = URL(string: url) else {
            throw TransportError.invalidURL(url)
        }

        let delegate = PinnedTLSDelegate(expectedFingerprint: fingerprint)
        let config = URLSessionConfiguration.ephemeral
        config.waitsForConnectivity = false
        config.timeoutIntervalForRequest = 10
        let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)

        let task = session.webSocketTask(with: parsedURL)
        task.maximumMessageSize = Self.maxMessageSize

        do {
            try await withTaskCancellationHandler {
                try await withThrowingTaskGroup(of: Void.self) { group in
                    group.addTask {
                        try await withCheckedThrowingContinuation { cont in
                            delegate.registerOpenWaiter(cont)
                            task.resume()
                        }
                    }
                    group.addTask {
                        try await Task.sleep(for: timeout)
                        task.cancel(with: .goingAway, reason: nil)
                        delegate.cancelOpenWaiter(error: TransportError.handshakeTimeout(url: url))
                        throw TransportError.handshakeTimeout(url: url)
                    }
                    _ = try await group.next()
                    group.cancelAll()
                }
            } onCancel: {
                task.cancel(with: .goingAway, reason: nil)
                delegate.cancelOpenWaiter(error: CancellationError())
                session.invalidateAndCancel()
            }
        } catch {
            task.cancel(with: .goingAway, reason: nil)
            session.invalidateAndCancel()
            throw error
        }

        return URLSessionWebSocketHandle(url: url, session: session, delegate: delegate, task: task)
    }
}

// MARK: - RFC 8305 Happy-Eyeballs Staggered Racer

public struct DialOutcome: Sendable {
    public let socket: any WebSocketHandle
    public let handshakeRTT: Duration
}

private enum RaceEvent: Sendable {
    case primaryResult(Result<DialOutcome, Error>)
    case secondaryResult(Result<DialOutcome, Error>)
    case staggerElapsed
}

public enum HappyEyeballsRacer {
    /// Races candidate URLs through TLS pin verification + WebSocket Upgrade only (before `hello`).
    /// Starts primary immediately; launches remaining candidates as soon as EITHER primary fails
    /// OR `staggerDelay` (default 400ms) elapses. Explicitly closes any runner-up sockets that also succeed.
    public static func race(
        urls: [String],
        fingerprint: String,
        rttByURL: [String: Duration] = [:],
        deprioritizeMDNS: Bool = false,
        staggerDelay: Duration = .milliseconds(400),
        perAttemptTimeout: Duration = .seconds(10),
        dialer: any WebSocketDialer
    ) async throws -> DialOutcome {
        let candidates = orderCandidates(urls: urls, rttByURL: rttByURL, deprioritizeMDNS: deprioritizeMDNS)
        guard !candidates.isEmpty else {
            throw TransportError.noAddresses
        }

        if candidates.count == 1 {
            let started = ContinuousClock.now
            let socket = try await dialer.dial(url: candidates[0], fingerprint: fingerprint, timeout: perAttemptTimeout)
            return DialOutcome(socket: socket, handshakeRTT: started.duration(to: .now))
        }

        return try await withThrowingTaskGroup(of: RaceEvent.self) { group in
            let primary = candidates[0]
            let rest = Array(candidates.dropFirst())
            var launchedRest = false

            group.addTask {
                .primaryResult(
                    await dialResult(url: primary, fingerprint: fingerprint, timeout: perAttemptTimeout, dialer: dialer)
                )
            }
            group.addTask {
                try? await Task.sleep(for: staggerDelay)
                return .staggerElapsed
            }

            func launchRemainingIfNeeded() {
                guard !launchedRest else { return }
                launchedRest = true
                for url in rest {
                    group.addTask {
                        .secondaryResult(
                            await dialResult(
                                url: url, fingerprint: fingerprint, timeout: perAttemptTimeout, dialer: dialer))
                    }
                }
            }

            var fingerprintError: Error?
            var lastError: Error?
            var winner: DialOutcome?

            while let event = try await group.next() {
                switch event {
                case .staggerElapsed:
                    if winner == nil {
                        launchRemainingIfNeeded()
                    }
                case .primaryResult(let result):
                    switch result {
                    case .success(let outcome):
                        if winner == nil {
                            winner = outcome
                            group.cancelAll()
                        } else {
                            outcome.socket.close(code: .goingAway)
                        }
                    case .failure(let error):
                        if case TransportError.fingerprintMismatch = error {
                            fingerprintError = error
                        } else if !(error is CancellationError) {
                            lastError = error
                        }
                        // Fast-fail RFC 8305 behavior: launch remaining URLs immediately without waiting 400ms.
                        if winner == nil {
                            launchRemainingIfNeeded()
                        }
                    }
                case .secondaryResult(let result):
                    switch result {
                    case .success(let outcome):
                        if winner == nil {
                            winner = outcome
                            group.cancelAll()
                        } else {
                            // Explicitly close runner-up sockets that completed concurrently.
                            outcome.socket.close(code: .goingAway)
                        }
                    case .failure(let error):
                        if case TransportError.fingerprintMismatch = error {
                            fingerprintError = error
                        } else if !(error is CancellationError) {
                            lastError = error
                        }
                    }
                }
            }

            if let winner {
                return winner
            }
            throw fingerprintError ?? lastError ?? TransportError.noAddresses
        }
    }

    public static func orderCandidates(
        urls: [String],
        rttByURL: [String: Duration],
        deprioritizeMDNS: Bool = false
    ) -> [String] {
        let clean = PairingLinkParser.deduplicatedValidURLs(urls)
        guard clean.count > 1 else { return clean }
        if deprioritizeMDNS {
            // Keep RFC1918 IPs prioritized (subnet-routed Tailscale/WireGuard uses them directly with `no-resolve`);
            // only move `.local`/`.lan` mDNS hostnames behind IP/public candidates on cellular-only paths.
            let routable = clean.filter { !isMDNSHost($0) }
            let mdns = clean.filter { isMDNSHost($0) }
            if let primary = routable.first {
                let remaining = routable.dropFirst().sorted { lhs, rhs in
                    switch (rttByURL[lhs], rttByURL[rhs]) {
                    case (.some(let l), .some(let r)): return l < r
                    case (.some, .none): return true
                    default: return false
                    }
                }
                return [primary] + remaining + mdns
            }
        }
        let primary = clean[0]
        let remaining = clean.dropFirst().sorted { lhs, rhs in
            switch (rttByURL[lhs], rttByURL[rhs]) {
            case (.some(let l), .some(let r)): return l < r
            case (.some, .none): return true
            default: return false
            }
        }
        return [primary] + remaining
    }

    private static func isMDNSHost(_ urlString: String) -> Bool {
        guard let host = URLComponents(string: urlString)?.host?.lowercased() else { return false }
        return host.hasSuffix(".local") || host.hasSuffix(".lan")
    }

    private static func dialResult(
        url: String,
        fingerprint: String,
        timeout: Duration,
        dialer: any WebSocketDialer
    ) async -> Result<DialOutcome, Error> {
        let started = ContinuousClock.now
        do {
            let socket = try await dialer.dial(url: url, fingerprint: fingerprint, timeout: timeout)
            return .success(DialOutcome(socket: socket, handshakeRTT: started.duration(to: .now)))
        } catch {
            return .failure(error)
        }
    }
}

// MARK: - Diagnostics & Transport Events

public struct ConnectionLogEntry: Identifiable, Sendable, Equatable {
    public let id: UUID
    public let timestamp: Date
    public let message: String

    public init(id: UUID = UUID(), timestamp: Date = Date(), message: String) {
        self.id = id
        self.timestamp = timestamp
        self.message = message
    }
}

public enum TransportEvent: Sendable {
    case statusChanged(ConnectionStatus)
    case routeChanged(url: String, kind: URLRouteKind, rttMs: Int)
    case piggybackedSubscribe(String)
    case message(ServerMessage)
    case log(ConnectionLogEntry)
}

// MARK: - GookoConnection Actor

public actor GookoConnection {
    private static let logger = Logger(subsystem: AppIdentity.bundleID, category: "transport")
    /// Sensitive backoff ladder tuned for leaving home Wi-Fi while Surge brings up Tailscale (1–3s),
    /// capping at 60s when online dials keep failing to conserve cellular/Wi-Fi battery.
    private static let backoffDelays: [Duration] = [
        .milliseconds(500),
        .seconds(1),
        .seconds(2),
        .seconds(4),
        .seconds(8),
        .seconds(15),
        .seconds(30),
        .seconds(60),
    ]

    nonisolated public let events: AsyncStream<TransportEvent>
    private let eventContinuation: AsyncStream<TransportEvent>.Continuation
    private let dialer: any WebSocketDialer
    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()

    var pairing: StoredPairing?
    private var activeSocket: (any WebSocketHandle)?
    private(set) var authenticated = false
    /// Bumped for every socket that gets authenticated. A probe or heartbeat that awaited a pong checks it afterwards,
    /// so a late answer about a replaced socket never restarts (or reports on) the connection that replaced it.
    private var socketGeneration: UInt64 = 0
    var status: ConnectionStatus = .unpaired
    private var retryIndex = 0
    private var rttByURL: [String: Duration] = [:]
    private var loopGeneration: UInt64 = 0

    struct TransportPathSnapshot: Equatable, Sendable {
        let wifi: Bool
        let cellular: Bool
        let tunnelSignature: String

        var isCellularOnly: Bool { cellular && !wifi }
    }

    struct PathUpdate: Sendable {
        let signature: String
        let satisfied: Bool
        let snapshot: TransportPathSnapshot
    }

    /// The server pings every 25 s and drops a silent socket, but iOS never sees those pings, so a socket that died
    /// without a path change (a tunnel relay switch, NAT timeout) would look connected until TCP gives up minutes later.
    private static let heartbeatInterval: Duration = .seconds(25)
    private static let heartbeatTimeout: Duration = .seconds(6)

    private var connectionLoopTask: Task<Void, Never>?
    private var heartbeatTask: Task<Void, Never>?
    private var heartbeatId: UInt64 = 0
    var pathDebounceTask: Task<Void, Never>?
    var pathMonitor: NWPathMonitor?
    var pathUpdatesTask: Task<Void, Never>?
    var pathUpdatesContinuation: AsyncStream<PathUpdate>.Continuation?
    var lastPathSignature: String?
    var currentTransportPath: TransportPathSnapshot?
    var socketTransportPath: TransportPathSnapshot?
    private(set) var isBackgrounded = false
    var isPathSatisfied = true
    private var pathSatisfiedWaiter: CheckedContinuation<Void, Never>?
    private var lastReceivedAt: ContinuousClock.Instant = .now

    /// Pauses heartbeat, path monitor, and background reconnect loops while iOS is backgrounded to save battery.
    public func setBackgrounded(_ backgrounded: Bool) {
        guard isBackgrounded != backgrounded else { return }
        isBackgrounded = backgrounded
        if backgrounded {
            stopHeartbeat()
            pathDebounceTask?.cancel()
            pathDebounceTask = nil
            stopPathMonitor()
            if !authenticated {
                loopGeneration &+= 1
                connectionLoopTask?.cancel()
                connectionLoopTask = nil
                resumePathWaiter()
            }
        } else {
            guard pairing != nil, !status.isTerminalError else { return }
            startPathMonitorIfNeeded()
            if authenticated, let socket = activeSocket {
                _ = startHeartbeat(on: socket, socketGeneration: socketGeneration)
            } else if connectionLoopTask == nil {
                retryIndex = 0
                restartLoop()
            }
        }
    }

    func resumePathWaiter() {
        let waiter = pathSatisfiedWaiter
        pathSatisfiedWaiter = nil
        waiter?.resume()
    }

    public init(dialer: any WebSocketDialer = PinnedWebSocketDialer()) {
        let (stream, continuation) = AsyncStream.makeStream(of: TransportEvent.self)
        self.events = stream
        self.eventContinuation = continuation
        self.dialer = dialer
    }

    deinit {
        pathMonitor?.cancel()
        pathUpdatesContinuation?.finish()
        pathUpdatesTask?.cancel()
        pathDebounceTask?.cancel()
        connectionLoopTask?.cancel()
        heartbeatTask?.cancel()
        pathSatisfiedWaiter?.resume()
        pathSatisfiedWaiter = nil
        eventContinuation.finish()
    }

    /// Redeems a one-time pairing link and returns credentials ready to persist in Keychain.
    public func pair(link: SafePairingLink, deviceName: String) async throws -> StoredPairing {
        emitLog(L10n.t("log.pairingStart", link.urls.count))
        let outcome = try await HappyEyeballsRacer.race(
            urls: link.urls,
            fingerprint: link.fp,
            dialer: dialer
        )
        let socket = outcome.socket
        defer { socket.close(code: .normalClosure) }

        let pairText = try encodeClientMessage(.pair(code: link.code, name: deviceName))
        try await socket.send(text: pairText)

        let reply: ServerMessage = try await withTaskCancellationHandler {
            try await withThrowingTaskGroup(of: ServerMessage.self) { group in
                group.addTask {
                    let localDecoder = JSONDecoder()
                    while true {
                        let raw = try await socket.receiveText()
                        let data = Data(raw.utf8)
                        guard let msg = try? localDecoder.decode(ServerMessage.self, from: data) else { continue }
                        switch msg {
                        case .paired, .pairFailed:
                            return msg
                        default:
                            continue
                        }
                    }
                }
                group.addTask {
                    try await Task.sleep(for: .seconds(15))
                    socket.close(code: .goingAway)
                    throw TransportError.handshakeTimeout(url: socket.url)
                }
                guard let first = try await group.next() else {
                    throw TransportError.disconnected
                }
                group.cancelAll()
                return first
            }
        } onCancel: {
            socket.close(code: .goingAway)
        }

        switch reply {
        case .paired(let deviceId, let token):
            let ordered = [socket.url] + link.urls.filter { $0 != socket.url }
            emitLog(L10n.t("log.pairingSuccess", deviceId))
            return StoredPairing(urls: ordered, fp: link.fp, token: token, deviceId: deviceId, lastGoodURL: socket.url)
        case .pairFailed(let reason):
            emitLog(L10n.t("log.pairingRejected", reason))
            throw TransportError.pairingFailed(reason)
        default:
            throw TransportError.pairingFailed(L10n.t("error.unexpectedReply"))
        }
    }

    private var initialSubscribeProvider: (@Sendable () async -> HelloSubscribe?)?

    public func setInitialSubscribeProvider(_ provider: (@Sendable () async -> HelloSubscribe?)?) {
        self.initialSubscribeProvider = provider
    }

    /// Returns the active authenticated pinned-TLS HTTPS endpoint & bearer token, or nil when disconnected/unpaired.
    public func currentHTTPSTarget() -> HTTPSMediaTarget? {
        guard authenticated, let pairing, let raw = activeSocket?.url, var comps = URLComponents(string: raw) else {
            return nil
        }
        comps.scheme = "https"
        comps.path = ""
        comps.query = nil
        comps.fragment = nil
        guard let baseURL = comps.url else { return nil }
        return HTTPSMediaTarget(baseURL: baseURL, fingerprint: pairing.fp, token: pairing.token)
    }

    public func start(with pairing: StoredPairing) {
        self.pairing = pairing
        self.retryIndex = 0
        startPathMonitorIfNeeded()
        restartLoop()
    }

    public func stop(finalStatus: ConnectionStatus = .unpaired) {
        loopGeneration &+= 1
        connectionLoopTask?.cancel()
        connectionLoopTask = nil
        resumePathWaiter()
        stopHeartbeat()
        pathDebounceTask?.cancel()
        pathDebounceTask = nil
        stopPathMonitor()
        socketTransportPath = nil
        activeSocket?.close(code: .goingAway)
        activeSocket = nil
        authenticated = false
        pairing = nil
        setStatus(finalStatus)
    }

    @discardableResult
    public func mergeHostCandidates(from host: HostInfo, defaultPort: Int = 4801) -> StoredPairing? {
        guard var current = pairing else { return nil }
        var extra: [String] = host.publicUrls
        for ip in host.lanAddresses {
            if let formatted = PairingLinkParser.formatServerURL(host: ip, port: defaultPort) {
                extra.append(formatted)
            }
        }
        let merged = PairingLinkParser.deduplicatedValidURLs(current.orderedURLs + extra)
        guard merged != current.urls else { return current }
        current.urls = merged
        self.pairing = current
        emitLog(L10n.t("log.syncHostUrls", merged.count))
        return current
    }

    public func addCandidateURL(_ normalizedURL: String) -> StoredPairing? {
        guard var current = pairing else { return nil }
        if !current.urls.contains(normalizedURL) {
            current.urls.append(normalizedURL)
            self.pairing = current
            emitLog(L10n.t("log.addedUrl", current.urls.count))
            if status != .connected {
                reconnectNow(reason: L10n.t("log.reason.addedUrl"))
            }
        }
        return current
    }

    public func removeCandidateURL(_ url: String) -> StoredPairing? {
        guard var current = pairing, current.urls.count > 1 else { return pairing }
        current.urls.removeAll { $0 == url }
        if current.lastGoodURL == url {
            current.lastGoodURL = current.urls.first
        }
        self.pairing = current
        emitLog(L10n.t("log.removedUrl", current.urls.count))
        return current
    }

    public func reconnectNow(reason: String? = nil) {
        guard pairing != nil, !status.isTerminalError else { return }
        emitLog(L10n.t("log.reconnectNow", reason ?? L10n.t("log.reason.manual")))
        retryIndex = 0
        activeSocket?.close(code: .goingAway)
        activeSocket = nil
        authenticated = false
        restartLoop()
    }

    /// Pings the live socket; reconnects if it is gone. Returns true when it started a reconnect.
    @discardableResult
    public func probeOrReconnect() async -> Bool {
        guard pairing != nil, !status.isTerminalError else { return false }
        guard let socket = activeSocket, authenticated else {
            reconnectNow(reason: L10n.t("log.reason.foregroundRecover"))
            return true
        }
        let generation = socketGeneration
        do {
            let rtt = try await socket.sendPing(timeout: .seconds(4))
            guard generation == socketGeneration, authenticated else { return false }
            rttByURL[socket.url] = rtt
            let rttMs = rtt.totalMilliseconds
            eventContinuation.yield(
                .routeChanged(url: socket.url, kind: effectiveRouteKind(for: socket.url), rttMs: rttMs))
            emitLog(L10n.t("log.probeOk", rttMs))
            return false
        } catch {
            // Cancelled (pull to refresh abandoned, view gone): no verdict on the socket, so leave it alone.
            guard !Task.isCancelled, !(error is CancellationError), generation == socketGeneration, authenticated else {
                return false
            }
            emitLog(L10n.t("log.probeTimeout"))
            reconnectNow(reason: L10n.t("log.reason.foregroundTimeout"))
            return true
        }
    }

    @discardableResult
    public func send(_ message: ClientMessage) async -> Bool {
        guard authenticated, let socket = activeSocket else { return false }
        do {
            let text = try encodeClientMessage(message)
            try await socket.send(text: text)
            return true
        } catch {
            Self.logger.error("Send failed: \(error.localizedDescription, privacy: .public)")
            return false
        }
    }

    // MARK: - Connection Loop (Generation-Guarded)

    private func restartLoop() {
        loopGeneration &+= 1
        let gen = loopGeneration
        connectionLoopTask?.cancel()
        connectionLoopTask = Task { [weak self] in
            await self?.runConnectionLoop(generation: gen)
        }
    }

    private func runConnectionLoop(generation: UInt64) async {
        while !Task.isCancelled && generation == self.loopGeneration {
            guard let currentPairing = pairing, !isBackgrounded else { return }
            // Suspend completely while offline (airplane mode / no route) instead of dialing every 15s forever.
            if !isPathSatisfied {
                setStatus(.offline)
                await withTaskCancellationHandler {
                    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                        if isPathSatisfied || isBackgrounded || Task.isCancelled || generation != self.loopGeneration {
                            continuation.resume()
                        } else {
                            pathSatisfiedWaiter?.resume()
                            pathSatisfiedWaiter = continuation
                        }
                    }
                } onCancel: {
                    Task { [weak self] in await self?.resumePathWaiter() }
                }
                guard !Task.isCancelled && generation == self.loopGeneration && !isBackgrounded else { return }
                retryIndex = 0
            }
            setStatus(retryIndex == 0 ? .connecting : .offline)

            var localSocket: (any WebSocketHandle)?
            do {
                let candidates = currentPairing.orderedURLs
                let dialPath = currentTransportPath
                socketTransportPath = dialPath
                let deprioritizeMDNS = dialPath?.isCellularOnly == true
                emitLog(L10n.t("log.racingDial", candidates.count))
                let outcome = try await HappyEyeballsRacer.race(
                    urls: candidates,
                    fingerprint: currentPairing.fp,
                    rttByURL: rttByURL,
                    deprioritizeMDNS: deprioritizeMDNS,
                    dialer: dialer
                )
                guard !Task.isCancelled && generation == self.loopGeneration else {
                    outcome.socket.close(code: .goingAway)
                    return
                }
                let socket = outcome.socket
                localSocket = socket
                activeSocket = socket
                rttByURL[socket.url] = outcome.handshakeRTT

                // Send `hello` ONLY on the single winning socket, piggybacking active subscription (-1 RTT) and presence state.
                let initialSub = await initialSubscribeProvider?()
                let helloState = isBackgrounded ? "away" : "focused"
                let helloConvId = isBackgrounded ? nil : initialSub?.conversation
                let helloText = try encodeClientMessage(
                    .hello(
                        token: currentPairing.token, platform: .ios, subscribe: initialSub, state: helloState,
                        conversationId: helloConvId))
                try await socket.send(text: helloText)

                // Wait for `welcome` within 10s, buffering any early messages until after `.connected`.
                let (welcomeMsg, bufferedMessages) = try await receiveInitialWelcome(on: socket)
                guard !Task.isCancelled && generation == self.loopGeneration else {
                    socket.close(code: .goingAway)
                    return
                }

                authenticated = true
                socketGeneration &+= 1
                retryIndex = 0
                if var updated = pairing {
                    updated.lastGoodURL = socket.url
                    pairing = updated
                }

                let rttMs = outcome.handshakeRTT.totalMilliseconds
                let routeKind = effectiveRouteKind(for: socket.url)
                socketTransportPath = currentTransportPath
                setStatus(.connected)
                eventContinuation.yield(.routeChanged(url: socket.url, kind: routeKind, rttMs: rttMs))
                emitLog(L10n.t("log.connectedRoute", routeKind.displayName, rttMs))
                if let subId = initialSub?.conversation {
                    eventContinuation.yield(.piggybackedSubscribe(subId))
                }
                eventContinuation.yield(.message(welcomeMsg))
                for msg in bufferedMessages {
                    eventContinuation.yield(.message(msg))
                }

                let heartbeat = startHeartbeat(on: socket, socketGeneration: socketGeneration)
                defer { stopHeartbeat(heartbeat) }
                try await readLoop(on: socket, generation: generation)
            } catch is CancellationError {
                localSocket?.close(code: .goingAway)
                return
            } catch let error as TransportError {
                localSocket?.close(code: .goingAway)
                guard generation == self.loopGeneration else { return }
                handleTerminalOrTransientError(error)
                if status.isTerminalError { return }
            } catch {
                let closeCode = localSocket?.closeCode ?? 0
                localSocket?.close(code: .goingAway)
                guard !Task.isCancelled && generation == self.loopGeneration else { return }
                if let terminal = mapCloseCode(closeCode) {
                    activeSocket = nil
                    authenticated = false
                    setStatus(terminal)
                    emitLog(L10n.t("log.serverClosed", terminal.displayLabel))
                    return
                }
                emitLog(L10n.t("log.disconnected", error.localizedDescription))
            }

            guard !Task.isCancelled && generation == self.loopGeneration else { return }
            if activeSocket?.url == localSocket?.url {
                activeSocket = nil
            }
            authenticated = false
            setStatus(.offline)

            let baseDelay = Self.backoffDelays[min(retryIndex, Self.backoffDelays.count - 1)]
            let jitterMs = max(
                100, Int((Double(baseDelay.totalMilliseconds) * Double.random(in: 0.85...1.15)).rounded()))
            let delay = Duration.milliseconds(jitterMs)
            retryIndex += 1
            emitLog(L10n.t("log.retryAfterMs", delay.totalMilliseconds))
            do {
                try await Task.sleep(for: delay)
            } catch {
                return
            }
        }
    }

    private func receiveInitialWelcome(on socket: any WebSocketHandle) async throws -> (ServerMessage, [ServerMessage])
    {
        try await withTaskCancellationHandler {
            try await withThrowingTaskGroup(of: (ServerMessage, [ServerMessage]).self) { group in
                group.addTask {
                    let localDecoder = JSONDecoder()
                    var buffered: [ServerMessage] = []
                    while true {
                        let raw = try await socket.receiveText()
                        let data = Data(raw.utf8)
                        do {
                            let message = try localDecoder.decode(ServerMessage.self, from: data)
                            if case .welcome = message {
                                return (message, buffered)
                            }
                            buffered.append(message)
                        } catch {
                            continue
                        }
                    }
                }
                group.addTask {
                    try await Task.sleep(for: .seconds(10))
                    socket.close(code: .goingAway)
                    throw TransportError.handshakeTimeout(url: socket.url)
                }
                guard let first = try await group.next() else {
                    throw TransportError.disconnected
                }
                group.cancelAll()
                return first
            }
        } onCancel: {
            socket.close(code: .goingAway)
        }
    }

    private func readLoop(on socket: any WebSocketHandle, generation: UInt64) async throws {
        while !Task.isCancelled && generation == self.loopGeneration {
            let raw = try await socket.receiveText()
            lastReceivedAt = .now
            let data = Data(raw.utf8)
            do {
                let message = try decoder.decode(ServerMessage.self, from: data)
                eventContinuation.yield(.message(message))
            } catch {
                Self.logger.warning("Failed to decode server message: \(error.localizedDescription, privacy: .public)")
            }
        }
    }

    /// Pings the live socket while the read loop runs; a missed pong means a dead socket, so reconnect right away.
    private func startHeartbeat(on socket: any WebSocketHandle, socketGeneration generation: UInt64) -> UInt64 {
        heartbeatTask?.cancel()
        heartbeatId &+= 1
        lastReceivedAt = .now
        let id = heartbeatId
        heartbeatTask = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    try await Task.sleep(for: Self.heartbeatInterval)
                } catch {
                    return
                }
                guard let self, await self.heartbeatTick(socket: socket, generation: generation) else { return }
            }
        }
        return id
    }

    /// Stops the heartbeat started for one socket; a later socket's heartbeat (different id) is left alone.
    private func stopHeartbeat(_ id: UInt64? = nil) {
        guard id == nil || id == heartbeatId else { return }
        heartbeatTask?.cancel()
        heartbeatTask = nil
    }

    /// One heartbeat round. False ends the heartbeat (the socket is gone or was replaced).
    private func heartbeatTick(socket: any WebSocketHandle, generation: UInt64) async -> Bool {
        guard generation == socketGeneration, authenticated, !isBackgrounded else { return false }
        // Skip redundant ping if server traffic arrived recently (active streaming already proves liveness).
        if ContinuousClock.now - lastReceivedAt < Self.heartbeatInterval - .seconds(2) {
            return true
        }
        do {
            let rtt = try await socket.sendPing(timeout: Self.heartbeatTimeout)
            guard generation == socketGeneration, authenticated else { return false }
            rttByURL[socket.url] = rtt
            return true
        } catch {
            guard !Task.isCancelled, generation == socketGeneration, authenticated else { return false }
            emitLog(L10n.t("log.heartbeatTimeout"))
            reconnectNow(reason: L10n.t("log.reason.heartbeatTimeout"))
            return false
        }
    }

    private func handleTerminalOrTransientError(_ error: TransportError) {
        switch error {
        case .fingerprintMismatch:
            setStatus(.fingerprintMismatch)
            emitLog(L10n.t("log.stopFingerprint"))
        case .revoked:
            setStatus(.revoked)
            emitLog(L10n.t("log.stopRevoked"))
        case .unauthorized:
            setStatus(.unauthorized)
            emitLog(L10n.t("log.stopUnauthorized"))
        default:
            emitLog(L10n.t("log.connectFailed", error.localizedDescription))
        }
    }

    private func mapCloseCode(_ code: Int) -> ConnectionStatus? {
        switch code {
        case 4403: .revoked
        case 4401: .unauthorized
        default: nil
        }
    }

    private func setStatus(_ newStatus: ConnectionStatus) {
        guard status != newStatus else { return }
        status = newStatus
        eventContinuation.yield(.statusChanged(newStatus))
    }

    private func emitLog(_ text: String) {
        Self.logger.info("\(text, privacy: .public)")
        eventContinuation.yield(.log(ConnectionLogEntry(message: text)))
    }

    private func encodeClientMessage(_ message: ClientMessage) throws -> String {
        let data = try encoder.encode(message)
        guard let text = String(data: data, encoding: .utf8) else {
            throw TransportError.disconnected
        }
        return text
    }

    private func effectiveRouteKind(for url: String) -> URLRouteKind {
        let base = PairingLinkParser.routeKind(for: url)
        if base == .local, currentTransportPath?.isCellularOnly == true {
            return .tailscale
        }
        return base
    }
}
