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
        let shown = assistantsByUse
        let faces = shown.map { SharedFace(conversation: $0, face: face(of: $0)) }
        let language = AppLanguage.shared.setting.rawValue
        let key = PublishedAssistants(language: language, faces: faces)
        guard key != publishedAssistants else { return }
        let gone = Set((SharedAssistants.load()?.assistants ?? []).map(\.id)).subtracting(shown.map(\.id))
        let shared = SharedAssistants(language: language, assistants: shown.map { sharedAssistant($0) })
        do { try shared.save() } catch { return }
        publishedAssistants = key
        gone.forEach(AssistantDonation.forget)
        UIApplication.shared.shortcutItems = QuickActions.items(for: shared.assistants)
        GookoShortcuts.updateAppShortcutParameters()
    }

    /// This device is no longer paired: nothing of that server's stays where the system shows it.
    func withdrawAssistants() {
        publishedAssistants = nil
        pendingShares = []
        pendingNewTask = false
        SharedAssistants.clear()
        ShareInbox.shared.clear()
        AssistantDonation.forgetAll()
        UIApplication.shared.shortcutItems = []
        handoff.show(nil)
    }

    /// A message was accepted: the share sheet suggests the assistants written to.
    func noteWritten(to conversationId: String) {
        guard let conversation = conversations.homeAssistants.first(where: { $0.id == conversationId }) else { return }
        AssistantDonation.donate(sharedAssistant(conversation))
    }

    /// Takes what was shared while the app was away, and goes to the newest one's chat, where its composer picks it up
    /// (`SharedContentReceiver`).
    func collectShares() {
        guard pairing != nil else { return }
        let known = Set(pendingShares.map(\.id))
        let items = ShareInbox.shared.items()
        guard let newest = items.last(where: { !known.contains($0.id) && !takenShares.contains($0.id) }) else { return }
        pendingShares = items.filter { !takenShares.contains($0.id) }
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

/// What `publishAssistants` last wrote, without the pictures' bytes.
struct PublishedAssistants: Equatable {
    let language: String
    let faces: [SharedFace]
}

struct SharedFace: Equatable {
    let id: String
    let name: String
    let face: AvatarFace

    init(conversation: ConversationInfo, face: AvatarFace) {
        id = conversation.id
        name = conversation.title
        self.face = face
    }
}

/// An avatar as a picture file, for where the app's own views are not: the system draws it at 60 pt at most.
@MainActor
enum SharedAvatar {
    private static let side: CGFloat = 180

    static func png(_ face: AvatarFace, name: String) -> Data {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let bounds = CGRect(x: 0, y: 0, width: side, height: side)
        return UIGraphicsImageRenderer(size: bounds.size, format: format).pngData { context in
            if let image = face.uiImage(side: side) {
                image.draw(in: bounds)
                return
            }
            // The initial, always as in light mode: the share sheet of either mode shows this one picture.
            let light = UITraitCollection(userInterfaceStyle: .light)
            ChatPalette.assistantBubbleFill.resolvedColor(with: light).setFill()
            context.fill(bounds)
            let initial = name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(1).uppercased()
            let text = NSAttributedString(
                string: initial.isEmpty ? "A" : initial,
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
