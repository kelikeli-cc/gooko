import Foundation
import Observation

/// One share: what came in, the assistant it goes to, and how it ended. Nothing is sent from here: it goes in the
/// assistant's input box, for the person to look at and send.
@MainActor
@Observable
final class ShareModel {
    enum Phase: Equatable {
        case choosing
        /// In the input box, but the system did not open Gooko.
        case saved(String)
        case failed
    }

    let assistants: [SharedAssistant]
    private(set) var phase = Phase.choosing
    /// The assistant chosen, while what was shared is still being read.
    private(set) var chosen: String?
    private(set) var unreadable = 0

    @ObservationIgnored private var loading: Task<ShareLoader.Loaded?, Never>?
    @ObservationIgnored private var parcel: ShareInbox.Parcel?
    @ObservationIgnored private var delivery: Task<Void, Never>?
    private let inbox: ShareInbox
    private let openGooko: @MainActor (String) async -> Bool
    private let finish: @MainActor () -> Void

    init(
        assistants: [SharedAssistant], inbox: ShareInbox = .shared, openGooko: @escaping @MainActor (String) async -> Bool,
        finish: @escaping @MainActor () -> Void
    ) {
        self.assistants = assistants
        self.inbox = inbox
        self.openGooko = openGooko
        self.finish = finish
    }

    /// Starts reading at once, so it is usually there by the time an assistant is chosen. `suggested`: the one tapped
    /// in the share sheet's first row.
    func start(_ items: [NSExtensionItem], suggested: String?) {
        guard loading == nil, !assistants.isEmpty else { return }
        guard let parcel = try? inbox.newParcel() else {
            phase = .failed
            return
        }
        self.parcel = parcel
        loading = Task {
            let loaded = await ShareLoader.load(items, into: parcel)
            unreadable = loaded.unreadable
            if loaded.isEmpty { phase = .failed }
            return loaded.isEmpty ? nil : loaded
        }
        if let suggested, let assistant = assistants.first(where: { $0.id == suggested }) { choose(assistant) }
    }

    func choose(_ assistant: SharedAssistant) {
        guard chosen == nil, let loading, let parcel else { return }
        chosen = assistant.id
        // Something left out is said before the rest goes: chosen once more, it goes without.
        let warned = unreadable > 0
        delivery = Task {
            guard let loaded = await loading.value, !Task.isCancelled else { return }
            if loaded.unreadable > 0, !warned {
                chosen = nil
                return
            }
            do {
                try inbox.commit(parcel, to: assistant.id, text: loaded.text)
            } catch {
                phase = .failed
                return
            }
            self.parcel = nil
            AssistantDonation.donate(assistant)
            if await openGooko(assistant.id) {
                finish()
            } else {
                phase = .saved(assistant.name)
            }
        }
    }

    /// Dismissed: what was read goes, unless it is in the inbox already.
    func abandon() {
        delivery?.cancel()
        loading?.cancel()
        parcel?.discard()
        parcel = nil
    }

    func done() { finish() }
}
