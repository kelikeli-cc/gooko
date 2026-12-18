import Foundation

extension AppState {
    /// Loads the chosen pictures the person's Gooko and assistants show (`AvatarImages`), whenever the lists change:
    /// from the file cache's disk when they are there, else from the server.
    func prewarmAvatars() {
        let ids = Set((conversations.map(\.avatar) + assistants.map(\.avatar)).compactMap { $0?.fileId })
        guard !ids.isEmpty else { return }
        AvatarImages.shared.want(ids, cache: fileCache) { [weak self] id in
            guard let self else { throw TransportError.disconnected }
            return try await self.readFileData(fileId: id, thumb: false)
        }
    }
}
