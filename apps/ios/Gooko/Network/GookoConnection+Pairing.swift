import Foundation

/// Pairing: before there is a connection to keep, with a link or with the code a computer shows.
extension GookoConnection {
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

        let reply = try await Self.ask(.pair(code: link.code, name: deviceName), on: socket)
        let ordered = [socket.url] + link.urls.filter { $0 != socket.url }
        return try paired(reply, urls: ordered, fp: link.fp)
    }

    /// Pairs with the code a computer shows, at its address. No certificate is known yet, so the one shown goes into
    /// the exchange: it is kept, and this device named, only after the server's proof that it knows the code and shows
    /// that certificate (`PairingCodeExchange`).
    public func pair(digits: String, at url: String, deviceName: String) async throws -> StoredPairing {
        emitLog(L10n.t("log.pairingStart", 1))
        let (socket, fingerprint) = try await dialer.dialUnverified(url: url, timeout: .seconds(10))
        defer { socket.close(code: .normalClosure) }
        let exchange = try PairingCodeExchange(digits: digits, fingerprint: fingerprint)
        let answer = try await Self.ask(exchange.first, on: socket)
        // Said by nobody known yet, and shown to the person: only a reason the app has words for.
        if case .pairFailed(let reason) = answer, ["expired", "locked", "rate_limited"].contains(reason) {
            throw TransportError.pairingFailed(reason)
        }
        // Nothing else counts before the proof, a `paired` least of all: it would pin whoever answered.
        guard case .pairShare(let share, let proof) = answer, let mine = exchange.prove(share: share, proof: proof)
        else { throw TransportError.pairingFailed("unknown") }
        let reply = try await Self.ask(.pairProof(proof: mine, name: deviceName), on: socket)
        return try paired(reply, urls: [url], fp: fingerprint)
    }

    /// What is kept of a pairing the server agreed to.
    private func paired(_ reply: ServerMessage, urls: [String], fp: String) throws -> StoredPairing {
        switch reply {
        case .paired(let deviceId, let token):
            emitLog(L10n.t("log.pairingSuccess", deviceId))
            return StoredPairing(urls: urls, fp: fp, token: token, deviceId: deviceId, lastGoodURL: urls.first)
        case .pairFailed(let reason):
            emitLog(L10n.t("log.pairingRejected", reason))
            throw TransportError.pairingFailed(reason)
        default:
            throw TransportError.pairingFailed(L10n.t("error.unexpectedReply"))
        }
    }

    /// Sends one message of a pairing and waits, bounded, for the answer to it.
    private static func ask(_ message: ClientMessage, on socket: any WebSocketHandle) async throws -> ServerMessage {
        try await socket.send(text: String(decoding: JSONEncoder().encode(message), as: UTF8.self))
        return try await withTaskCancellationHandler {
            try await withThrowingTaskGroup(of: ServerMessage.self) { group in
                group.addTask {
                    let localDecoder = JSONDecoder()
                    while true {
                        let raw = try await socket.receiveText()
                        let data = Data(raw.utf8)
                        guard let msg = try? localDecoder.decode(ServerMessage.self, from: data) else { continue }
                        switch msg {
                        case .paired, .pairFailed, .pairShare:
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
    }
}
