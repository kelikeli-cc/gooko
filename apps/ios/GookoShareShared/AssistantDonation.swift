import Foundation
import Intents

/// Tells the system which assistants the person writes to, so the share sheet suggests them in its first row. It gets
/// the name and the picture; never what was said.
enum AssistantDonation {
    static func donate(_ assistant: SharedAssistant) {
        let intent = INSendMessageIntent(
            recipients: nil, outgoingMessageType: .outgoingMessageText, content: nil,
            speakableGroupName: INSpeakableString(spokenPhrase: assistant.name), conversationIdentifier: assistant.id,
            serviceName: nil, sender: nil, attachments: nil)
        intent.setImage(INImage(imageData: assistant.avatar), forParameterNamed: \.speakableGroupName)
        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .outgoing
        interaction.groupIdentifier = assistant.id
        interaction.donate(completion: nil)
    }

    /// An assistant that is gone is not suggested any longer.
    static func forget(_ conversationId: String) {
        INInteraction.delete(with: conversationId, completion: nil)
    }

    static func forgetAll() {
        INInteraction.deleteAll(completion: nil)
    }
}
