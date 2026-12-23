import UIKit

/// What the system shows of the person's assistants while the app is not on screen (the share sheet, the icon's menu,
/// Shortcuts), and what comes back from there.
extension AppState {
    /// Every assistant, the ones last talked with first.
    var assistantsByUse: [ConversationInfo] {
        let all = conversations.homeAssistants
        let recent = recentAssistantIds.compactMap { id in all.first { $0.id == id } }
        return recent + all.filter { !recentAssistantIds.contains($0.id) }
    }

    /// Going to the background: the moment before any of it can be seen. Writes only what changed.
    func publishAssistants() {
        guard pairing != nil else { return }
        let shared = SharedAssistants(
            language: AppLanguage.shared.setting.rawValue, assistants: assistantsByUse.map { sharedAssistant($0) })
        let before = SharedAssistants.load()
        guard shared != before else { return }
        do { try shared.save() } catch { return }
        Set((before?.assistants ?? []).map(\.id)).subtracting(shared.assistants.map(\.id))
            .forEach(AssistantDonation.forget)
        UIApplication.shared.shortcutItems = QuickActions.items(for: shared.assistants)
        GookoShortcuts.updateAppShortcutParameters()
    }

    /// This device is no longer paired: nothing of that server's stays where the system shows it.
    func withdrawAssistants() {
        pendingShares = []
        pendingNewTask = false
        SharedAssistants.clear()
        ShareInbox.shared.clear()
        AssistantDonation.forgetAll()
        UIApplication.shared.shortcutItems = []
    }

    /// The share sheet suggests the assistants written to.
    func noteAccepted(_ command: Command, in conversationId: String) {
        switch command {
        case .prompt, .followUp: break
        default: return
        }
        guard let conversation = conversations.homeAssistants.first(where: { $0.id == conversationId }) else { return }
        AssistantDonation.donate(sharedAssistant(conversation))
    }

    /// Takes what was shared while the app was away, and goes to the newest one's chat, where its composer picks it up
    /// (`SharedContentReceiver`).
    func collectShares() {
        guard pairing != nil else { return }
        let waiting = ShareInbox.shared.items().filter { !takenShares.contains($0.id) }
        guard let newest = waiting.last, !pendingShares.contains(where: { $0.id == newest.id }) else { return }
        pendingShares = waiting
        if activeConversationId != newest.conversationId { pendingDeepLinkConversationId = newest.conversationId }
    }

    /// The caller has them now, and removes each from the inbox once it is in the composer.
    func takeShares(for conversationId: String) -> [SharedItem] {
        let mine = pendingShares.filter { $0.conversationId == conversationId }
        guard !mine.isEmpty else { return [] }
        pendingShares.removeAll { $0.conversationId == conversationId }
        takenShares.formUnion(mine.map(\.id))
        return mine
    }

    private func face(of conversation: ConversationInfo) -> AvatarFace {
        let isMain = conversation.kind == "main"
        let spec = isMain ? conversation.avatar : assistants.first { $0.conversationId == conversation.id }?.avatar
        let face = AvatarFace.of(spec, isMain: isMain)
        // A chosen picture not loaded yet looks as it does in the app meanwhile.
        if case .image = face, face.uiImage() == nil { return .of(nil, isMain: isMain) }
        return face
    }

    private func sharedAssistant(_ conversation: ConversationInfo) -> SharedAssistant {
        SharedAssistant(
            id: conversation.id, name: conversation.title,
            avatar: SharedAvatar.png(face(of: conversation), name: conversation.title))
    }
}

/// An avatar as a picture file, for where the app's own views are not: the system draws it at 60 pt at most.
@MainActor
enum SharedAvatar {
    private struct Drawn: Hashable {
        let face: AvatarFace
        let initial: String
    }

    private static let side: CGFloat = 180
    /// Asked for on every message sent and every time the app goes away; the few there are seldom change.
    private static var drawn: [Drawn: Data] = [:]

    static func png(_ face: AvatarFace, name: String) -> Data {
        let key = Drawn(face: face, initial: AvatarFace.initial(of: name))
        if let data = drawn[key] { return data }
        let data = draw(face, initial: key.initial)
        drawn[key] = data
        return data
    }

    private static func draw(_ face: AvatarFace, initial: String) -> Data {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let bounds = CGRect(x: 0, y: 0, width: side, height: side)
        return UIGraphicsImageRenderer(size: bounds.size, format: format).pngData { context in
            if let image = face.uiImage(side: side / 3) {
                image.draw(in: bounds)
                return
            }
            // The initial, always as in light mode: the share sheet of either mode shows this one picture.
            let light = UITraitCollection(userInterfaceStyle: .light)
            ChatPalette.assistantBubbleFill.resolvedColor(with: light).setFill()
            context.fill(bounds)
            let text = NSAttributedString(
                string: initial,
                attributes: [
                    // A picture's pixels, not text that follows the reader's text size.
                    .font: UIFont(descriptor: .preferredFontDescriptor(withTextStyle: .title1), size: side * 0.42),
                    .foregroundColor: UIColor.label.resolvedColor(with: light),
                ])
            let size = text.size()
            text.draw(at: CGPoint(x: (side - size.width) / 2, y: (side - size.height) / 2))
        }
    }
}
