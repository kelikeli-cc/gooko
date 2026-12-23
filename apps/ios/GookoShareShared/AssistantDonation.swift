import Foundation
import Intents

/// Tells the system who the person talks with: the share sheet suggests the assistants written to in its first row, and
/// a notification shows its assistant's picture. It gets the name and the picture; never what was said.
enum AssistantDonation {
    static func donate(_ assistant: SharedAssistant) {
        let intent = INSendMessageIntent(
            recipients: nil, outgoingMessageType: .outgoingMessageText, content: nil,
            speakableGroupName: INSpeakableString(spokenPhrase: assistant.name), conversationIdentifier: assistant.id,
            serviceName: nil, sender: nil, attachments: nil)
        intent.setImage(INImage(imageData: assistant.avatar), forParameterNamed: \.speakableGroupName)
        interaction(intent, .outgoing, with: assistant).donate(completion: nil)
    }

    /// A message from an assistant, for the notification that tells of it (`UNNotificationContent.updating(from:)`).
    /// `name`: the notification's own title, which the sender's name takes the place of.
    static func incoming(from assistant: SharedAssistant, as name: String) -> INInteraction {
        let sender = INPerson(
            personHandle: INPersonHandle(value: assistant.id, type: .unknown), nameComponents: nil, displayName: name,
            image: INImage(imageData: assistant.avatar), contactIdentifier: nil, customIdentifier: assistant.id)
        let intent = INSendMessageIntent(
            recipients: nil, outgoingMessageType: .outgoingMessageText, content: nil, speakableGroupName: nil,
            conversationIdentifier: assistant.id, serviceName: nil, sender: sender, attachments: nil)
        return interaction(intent, .incoming, with: assistant)
    }

    private static func interaction(
        _ intent: INIntent, _ direction: INInteractionDirection, with assistant: SharedAssistant
    ) -> INInteraction {
        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = direction
        interaction.groupIdentifier = assistant.id
        return interaction
    }

    /// An assistant that is gone is not suggested any longer.
    static func forget(_ conversationId: String) {
        INInteraction.delete(with: conversationId, completion: nil)
    }

    static func forgetAll() {
        INInteraction.deleteAll(completion: nil)
    }
}
