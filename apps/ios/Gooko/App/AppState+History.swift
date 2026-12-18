import Foundation

extension AppState {
    /// Asks for the page of history above what a conversation has loaded (EarlierHistory.swift). Safe to ask again and
    /// at any time: kept until it is answered, and ended when the loaded history changes underneath it.
    public func loadOlderHistory(for id: String) {
        earlierHistory.ask(id)
    }

    func makeEarlierHistory() -> EarlierHistory {
        let cache = historyCache
        return EarlierHistory(
            ports: EarlierHistory.Ports(
                earliestSeq: { [weak self] id in self?.viewModels[id]?.earliestSeq },
                epoch: { [weak self] id in self?.viewModels[id]?.epoch },
                isLoading: { [weak self] id in self?.viewModels[id]?.loadingHistory ?? false },
                setLoading: { [weak self] id, loading in self?.viewModels[id]?.setLoadingHistory(loading) },
                canAskHost: { [weak self] id in
                    guard let self, let vm = self.viewModels[id] else { return false }
                    return (self.subscribed.contains(id) || vm.archivedInfo != nil)
                        && self.connectionStatus == .connected
                        && !self.awaitingSnapshot.contains(id)
                },
                readCache: { id, epoch, beforeSeq, limit in
                    await cache.loadOlder(conversation: id, epoch: epoch, beforeSeq: beforeSeq, limit: limit)
                },
                askHost: { [weak self] id, beforeSeq, limit in
                    await self?.connection.send(.history(conversation: id, beforeSeq: beforeSeq, limit: limit)) ?? false
                },
                prepend: { [weak self] id, entries in
                    guard let vm = self?.viewModels[id] else { return }
                    await vm.prependHistoryOffMain(entries)
                }
            ))
    }
}
