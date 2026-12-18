import Foundation
import Testing
@testable import Gooko

@Suite("Secret Requests")
struct SecretTests {
    @Test("ConversationReducer applies gooko_dock secret attention and preserves it across idle state")
    func reducesSecretRequestLiveEvent() {
        var view = ConversationViewState.empty
        let event: JSONValue = .object([
            "type": .string("gooko_dock"),
            "dock": .object([
                "queue": .array([]),
                "handoff": .array([]),
                "notes": .array([]),
                "attention": .array([
                    .object([
                        "id": .string("req-1"),
                        "kind": .string("secret"),
                        "createdAt": .number(1_700_000_000_000),
                        "payload": .object([
                            "id": .string("req-1"),
                            "callId": .string("call-1"),
                            "conversationId": .string("main"),
                            "name": .string("STRIPE_API_KEY"),
                            "label": .string("Stripe 测试密钥"),
                            "reason": .string("用于验证支付接口"),
                            "suggestedScope": .string("hour"),
                            "existsInKeychain": .bool(true),
                            "createdAt": .number(1_700_000_000_000),
                        ]),
                    ])
                ]),
                "notices": .array([]),
            ]),
        ])

        let changes = ConversationReducer.applyLiveEventInPlace(event, to: &view)
        #expect(changes.dockChanged == true)
        #expect(view.draft.dock?.pendingSecretRequest?.id == "req-1")
        #expect(view.draft.dock?.pendingSecretRequest?.name == "STRIPE_API_KEY")
        #expect(view.draft.dock?.pendingSecretRequest?.suggestedScope == .hour)
        #expect(view.draft.dock?.pendingSecretRequest?.existsInKeychain == true)

        let afterIdle = ConversationReducer.applyState(.idle, to: view)
        #expect(afterIdle.draft.dock?.pendingSecretRequest?.id == "req-1")

        let clearEvent: JSONValue = .object([
            "type": .string("gooko_dock"),
            "dock": .object([
                "queue": .array([]), "handoff": .array([]), "notes": .array([]),
                "attention": .array([]), "notices": .array([]),
            ]),
        ])
        let clearChanges = ConversationReducer.applyLiveEventInPlace(clearEvent, to: &view)
        #expect(clearChanges.dockChanged == true)
        #expect(view.draft.dock?.pendingSecretRequest == nil)
    }

    @Test("A secret request carries the routine the owner may allow, and routine notices survive the idle state")
    func reducesRoutineSecrets() {
        var view = ConversationViewState.empty
        let request: JSONValue = .object([
            "type": .string("gooko_dock"),
            "dock": .object([
                "queue": .array([]),
                "handoff": .array([]),
                "notes": .array([]),
                "attention": .array([
                    .object([
                        "id": .string("req-2"),
                        "kind": .string("secret"),
                        "createdAt": .number(1_700_000_000_000),
                        "payload": .object([
                            "id": .string("req-2"),
                            "conversationId": .string("main"),
                            "name": .string("EXAMPLE_TOKEN"),
                            "suggestedScope": .string("permanent"),
                            "existsInKeychain": .bool(false),
                            "routine": .object(["id": .string("nightly-check"), "name": .string("夜间巡检")]),
                            "createdAt": .number(1_700_000_000_000),
                        ]),
                    ])
                ]),
                "notices": .array([
                    .object([
                        "kind": .string("routine_secret"),
                        "routine": .string("nightly-check"),
                        "name": .string("夜间巡检"),
                        "secrets": .array([.string("EXAMPLE_TOKEN")]),
                    ])
                ]),
            ]),
        ])
        let changes = ConversationReducer.applyLiveEventInPlace(request, to: &view)
        #expect(changes.dockChanged == true)
        #expect(
            view.draft.dock?.pendingSecretRequest?.routine == SecretRequestRoutine(id: "nightly-check", name: "夜间巡检"))
        #expect(
            view.draft.dock?.routineSecretNotices == [
                RoutineSecretNotice(routine: "nightly-check", name: "夜间巡检", secrets: ["EXAMPLE_TOKEN"])
            ])
        #expect(ConversationReducer.applyState(.idle, to: view).draft.dock?.routineSecretNotices.count == 1)

        let cleared: JSONValue = .object([
            "type": .string("gooko_dock"),
            "dock": .object([
                "queue": .array([]), "handoff": .array([]), "notes": .array([]),
                "attention": .array([]), "notices": .array([]),
            ]),
        ])
        _ = ConversationReducer.applyLiveEventInPlace(cleared, to: &view)
        #expect(view.draft.dock?.routineSecretNotices.isEmpty == true)
    }

    @Test("SecretsSnapshot decodes permanent, temporary, and authorizedForConversation fields")
    func decodesSecretsSnapshot() throws {
        let json = """
            {
              "permanent": [
                {
                  "name": "GITHUB_TOKEN",
                  "label": "GitHub CLI",
                  "createdAt": 1700000000000,
                  "updatedAt": 1700000005000,
                  "lastUsedAt": 1700000010000
                }
              ],
              "temporary": [
                {
                  "name": "TEMP_TOKEN",
                  "scope": "hour",
                  "conversationId": "main",
                  "conversationTitle": "Gooko",
                  "createdAt": 1700000000000,
                  "expiresAt": 1700003600000
                }
              ],
              "authorizedForConversation": ["GITHUB_TOKEN", "TEMP_TOKEN"]
            }
            """
        let decoded = try JSONDecoder().decode(SecretsSnapshot.self, from: Data(json.utf8))
        #expect(decoded.permanent.count == 1)
        #expect(decoded.permanent.first?.name == "GITHUB_TOKEN")
        #expect(decoded.temporary.count == 1)
        #expect(decoded.temporary.first?.scope == .hour)
        #expect(decoded.authorizedForConversation == ["GITHUB_TOKEN", "TEMP_TOKEN"])
    }
}
