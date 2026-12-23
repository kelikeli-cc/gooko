import Foundation
import Intents
import Testing
import UIKit

@testable import Gooko

private struct NoPairing: PairingStorage {
    func load() throws -> StoredPairing? { nil }
    func save(_ pairing: StoredPairing) throws {}
    func delete() throws {}
}

@MainActor
struct SystemEntryTests {
    private func assistant(_ id: String) -> SharedAssistant {
        SharedAssistant(id: id, name: id.uppercased(), avatar: Data())
    }

    @Test func eachItemOfTheIconsMenuLeadsWhereItSays() {
        let items = QuickActions.items(for: ["a", "b", "c", "d"].map(assistant))
        #expect(
            items.map { QuickActions.route(for: $0) } == [
                .newTask, .conversation("a"), .conversation("b"), .conversation("c"),
            ])
        #expect(items.dropFirst().map(\.localizedTitle) == ["A", "B", "C"])
    }

    @Test func theConversationOnScreenIsHandedOffByIdAlone() throws {
        let handoff = HandoffActivity()
        handoff.show("main_a")
        let activity = try #require(handoff.current)
        #expect(HandoffActivity.conversationId(in: activity) == "main_a")
        #expect(activity.userInfo?.count == 1)
        #expect(activity.title == nil)
        #expect(!activity.isEligibleForSearch)

        handoff.show("main_a")
        #expect(handoff.current === activity)
        handoff.show(nil)
        #expect(handoff.current == nil)
    }

    @Test func anActivityWithoutAUsableConversationOpensNothing() {
        let activity = NSUserActivity(activityType: HandoffActivity.type)
        #expect(HandoffActivity.conversationId(in: activity) == nil)
        activity.userInfo = ["conversationId": String(repeating: "x", count: 201)]
        #expect(HandoffActivity.conversationId(in: activity) == nil)
    }

    @Test func aShareGoesToItsOwnChatOnce() {
        let state = AppState(storage: NoPairing())
        state.pendingShares = ["main_a", "assistant_a_b"].map {
            SharedItem(id: "to-\($0)", conversationId: $0, text: "", files: [], createdAt: Date())
        }
        #expect(state.takeShares(for: "main_a").map(\.id) == ["to-main_a"])
        #expect(state.takeShares(for: "main_a").isEmpty)
        #expect(state.pendingShares.map(\.conversationId) == ["assistant_a_b"])
    }
}
