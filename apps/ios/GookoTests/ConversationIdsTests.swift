import Testing
import UIKit
@testable import Gooko

/// The same rules as the server's (src/shared/conversation-ids.ts, test/conversation-ids.test.ts).
@Suite("Conversation ids")
struct ConversationIdsTests {
    @Test("Say what a conversation is from its id alone")
    func kinds() {
        #expect(ConversationIds.isMain("main_u5e6f7a8b"))
        #expect(ConversationIds.kind(of: "main_u5e6f7a8b") == "main")
        #expect(ConversationIds.kind(of: "assistant_u5e6f7a8b_a9b8c7d6e") == "assistant")
        #expect(ConversationIds.parseAssistant("assistant_u-test_pip")! == ("u-test", "pip"))
        #expect(ConversationIds.isLongTerm("assistant_u1_pip") && ConversationIds.isLongTerm("main_u1"))
        // A session of a project called "main" is not anyone's Gooko: sessions never have `_`.
        #expect(!ConversationIds.isMain("main-fix-login-797216"))
        #expect(ConversationIds.kind(of: "main-fix-login-797216") == "session")
        #expect(ConversationIds.parseAssistant("assistant_pip") == nil)
        #expect(ConversationIds.kind(of: "run-capture-1") == "session")
    }

    @Test("An assistant keeps its bubble color: seeded by the person and the assistant")
    func bubbleSeed() {
        // `u5e6f7a8b:a9b8c7d6e` hashed into bucket 0 when the id was `assistant:u5e6f7a8b:a9b8c7d6e`; the new id
        // whole would be bucket 2, the slug alone 3.
        let tone = ChatBubbleTone.resolve(conversationId: "assistant_u5e6f7a8b_a9b8c7d6e", kind: "assistant")
        #expect(
            tone.fill.resolvedColor(with: UITraitCollection(userInterfaceStyle: .light))
                == AvatarArtRenderer.color("#5f3d6f"))
    }
}
