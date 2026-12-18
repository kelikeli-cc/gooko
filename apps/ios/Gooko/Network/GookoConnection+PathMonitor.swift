import Foundation
import Network

// MARK: - NWPathMonitor (700ms debounce for Wi-Fi <-> 5G & VPN/Tailscale subnet tunnel handoffs)

extension GookoConnection {
    func startPathMonitorIfNeeded() {
        guard pathMonitor == nil else { return }
        // One consumer, in order: a Task per update could reach the actor out of order during a Wi-Fi to 5G handoff
        // and leave `currentTransportPath` on a stale path.
        let (updates, continuation) = AsyncStream.makeStream(of: PathUpdate.self, bufferingPolicy: .bufferingNewest(16))
        pathUpdatesContinuation = continuation
        pathUpdatesTask = Task { [weak self] in
            for await update in updates {
                await self?.handlePathUpdate(
                    signature: update.signature, satisfied: update.satisfied, snapshot: update.snapshot)
            }
        }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { path in
            let ifaceNames = path.availableInterfaces.map { "\($0.type):\($0.name)" }.sorted().joined(separator: ",")
            let signature = "\(path.status)-\(ifaceNames)"
            let satisfied = path.status == .satisfied
            let tunnelSig = path.availableInterfaces
                .filter { $0.type == .other || $0.name.hasPrefix("utun") }
                .map(\.name)
                .sorted()
                .joined(separator: ",")
            let snapshot = TransportPathSnapshot(
                wifi: path.usesInterfaceType(.wifi) || path.usesInterfaceType(.wiredEthernet),
                cellular: path.usesInterfaceType(.cellular),
                tunnelSignature: tunnelSig
            )
            continuation.yield(PathUpdate(signature: signature, satisfied: satisfied, snapshot: snapshot))
        }
        monitor.start(queue: DispatchQueue(label: AppIdentity.name("pathmonitor"), qos: .utility))
        pathMonitor = monitor
    }

    func stopPathMonitor() {
        pathMonitor?.cancel()
        pathMonitor = nil
        pathUpdatesContinuation?.finish()
        pathUpdatesContinuation = nil
        pathUpdatesTask?.cancel()
        pathUpdatesTask = nil
        lastPathSignature = nil
        currentTransportPath = nil
        // `socketTransportPath` stays: the network the socket was dialed on, to compare with on the way back.
    }

    func handlePathUpdate(signature: String, satisfied: Bool, snapshot: TransportPathSnapshot) {
        isPathSatisfied = satisfied
        if satisfied { resumePathWaiter() }
        currentTransportPath = snapshot
        guard signature != lastPathSignature else { return }
        let isInitial = lastPathSignature == nil
        lastPathSignature = signature
        guard satisfied, pairing != nil, !status.isTerminalError else { return }
        if isInitial {
            // Back from the background on another network: the socket went with the old one. Redial now rather than
            // wait out the foreground ping.
            if authenticated, let dialed = socketTransportPath, dialed != snapshot {
                reconnectNow(reason: L10n.t("log.reason.pathSwitch"))
            }
            return
        }

        pathDebounceTask?.cancel()
        pathDebounceTask = Task { [weak self] in
            do {
                try await Task.sleep(for: .milliseconds(700))
            } catch {
                return
            }
            await self?.onDebouncedPathChange()
        }
    }

    func onDebouncedPathChange() async {
        let transportChanged = socketTransportPath != nil && socketTransportPath != currentTransportPath
        if status == .connected {
            if transportChanged {
                reconnectNow(reason: L10n.t("log.reason.pathSwitch"))
            } else {
                await probeOrReconnect()
            }
        } else if status == .connecting && !transportChanged {
            return
        } else {
            reconnectNow(reason: L10n.t("log.reason.pathChange"))
        }
    }
}
