import Foundation

/// What the person does with a docked card or notice that is not an answer to the conversation.
extension AppState {
    /// Answers a docked decision; nil answers: the update card's approval, which starts the update.
    func answerDecision(conversation id: String, request: String, answers: [AnsweredItem]?) async -> CommandAckResult {
        guard let answers else { return await startServerUpdate(request: request) }
        return await sendCommand(conversation: id, command: .answer(request: request, answers: answers))
    }

    /// The owner approved a `request_update` card: starts that update request (which also clears the card), as the
    /// desktop app does. Answers the way a sent answer does, so the card is guarded the same way meanwhile.
    func startServerUpdate(request: String) async -> CommandAckResult {
        do {
            _ = try await self.request(
                method: "server_update", params: ["op": .string("start"), "request": .string(request)])
            return .accepted
        } catch {
            return .failed(L10n.t("serverUpdate.notStarted", error.localizedDescription))
        }
    }

    /// Puts away a sign-in notice of an integration for this conversation ("Sign in later").
    func dismissMcpSignIn(conversation id: String, server: String) async throws {
        _ = try await request(
            method: "dismiss_mcp_signin", params: ["conversation": .string(id), "server": .string(server)])
    }
}
