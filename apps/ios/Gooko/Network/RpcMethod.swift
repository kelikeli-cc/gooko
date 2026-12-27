import Foundation

/// Why the server refused, in a response and over HTTP: its kind (`src/shared/error-codes.ts`) and words to show.
public struct WireError: Decodable, Sendable, Equatable {
    public let code: String
    public let message: String
}

/// The requests this app sends. Their names, params and answers are the server's: `src/shared/rpc-contracts.ts`
/// (`scripts/guard.mjs` checks each name).
public enum RpcMethod: String, Codable, Sendable {
    case clientSetState = "client.setState"

    case conversationsDraftSave = "conversations.draft.save"
    case conversationsHistoryGetAround = "conversations.history.getAround"
    case conversationsMarkRead = "conversations.markRead"
    case conversationsQueueClear = "conversations.queue.clear"
    case conversationsQueueDelete = "conversations.queue.delete"
    case conversationsQueueEdit = "conversations.queue.edit"
    case conversationsQueueSendNow = "conversations.queue.sendNow"
    case conversationsRecordsList = "conversations.records.list"
    case conversationsSearch = "conversations.search"
    case conversationsUnsentDismiss = "conversations.unsent.dismiss"

    case devicesCreatePairing = "devices.createPairing"
    case devicesRename = "devices.rename"
    case devicesRevoke = "devices.revoke"

    case jobsList = "jobs.list"
    case jobsStop = "jobs.stop"

    case mcpLoginDismiss = "mcp.login.dismiss"

    case pushRegister = "push.register"
    case pushTest = "push.test"

    case schedulesList = "schedules.list"
    case schedulesRun = "schedules.run"
    case schedulesRunsGet = "schedules.runs.get"
    case schedulesRunsList = "schedules.runs.list"
    case schedulesSecretsAllow = "schedules.secrets.allow"
    case schedulesSetEnabled = "schedules.setEnabled"

    case secretsDelete = "secrets.delete"
    case secretsList = "secrets.list"
    case secretsRequestsCancel = "secrets.requests.cancel"
    case secretsRevoke = "secrets.revoke"
    case secretsSubmit = "secrets.submit"

    case serverUpdateStart = "server.update.start"

    case sessionsCreate = "sessions.create"
    case sessionsDiffGet = "sessions.diff.get"
    case sessionsGet = "sessions.get"
    case sessionsPrMerge = "sessions.pr.merge"
    case sessionsPrSetFollowed = "sessions.pr.setFollowed"
    case sessionsRename = "sessions.rename"
    case sessionsSetupRetry = "sessions.setup.retry"
    case sessionsSetupSkip = "sessions.setup.skip"

    case settingsGet = "settings.get"
    case settingsUpdate = "settings.update"

    case suggestionsAccept = "suggestions.accept"
    case suggestionsDismiss = "suggestions.dismiss"

    case tasksComplete = "tasks.complete"
    case tasksHistoryList = "tasks.history.list"
    case tasksPark = "tasks.park"
    case tasksReopen = "tasks.reopen"
    case tasksUnpark = "tasks.unpark"

    /// Whether it only looks, so asking again does no harm (`readsOnly` in `src/shared/methods.ts`).
    var readsOnly: Bool {
        let verb = rawValue.split(separator: ".").last ?? ""
        return ["get", "list", "search", "test"].contains {
            verb == $0 || verb.hasPrefix($0) && verb.dropFirst($0.count).first!.isUppercase
        }
    }
}
