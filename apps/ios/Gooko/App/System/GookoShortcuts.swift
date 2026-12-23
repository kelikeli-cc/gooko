import AppIntents
import Foundation

/// An assistant as Siri and Shortcuts know it, from what the app last published (no connection needed).
struct AssistantEntity: AppEntity {
    static let typeDisplayRepresentation = TypeDisplayRepresentation(
        name: LocalizedStringResource("Assistant", table: "AppIntents"))
    static let defaultQuery = AssistantQuery()

    let id: String
    let name: String
    let avatar: Data

    init(_ assistant: SharedAssistant) {
        id = assistant.id
        name = assistant.name
        avatar = assistant.avatar
    }

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(name)", image: .init(data: avatar))
    }
}

struct AssistantQuery: EnumerableEntityQuery {
    func allEntities() async throws -> [AssistantEntity] {
        (SharedAssistants.load()?.assistants ?? []).map(AssistantEntity.init)
    }

    func entities(for identifiers: [String]) async throws -> [AssistantEntity] {
        try await allEntities().filter { identifiers.contains($0.id) }
    }

    func suggestedEntities() async throws -> [AssistantEntity] { try await allEntities() }
}

struct OpenAssistantIntent: OpenIntent {
    static let title = LocalizedStringResource("Open assistant", table: "AppIntents")

    @Parameter(title: LocalizedStringResource("Assistant", table: "AppIntents"))
    var target: AssistantEntity

    @MainActor
    func perform() async throws -> some IntentResult {
        SystemEntry.shared.route = .conversation(target.id)
        return .result()
    }
}

struct NewTaskIntent: AppIntent {
    static let title = LocalizedStringResource("New task", table: "AppIntents")
    static let supportedModes: IntentModes = .foreground

    @MainActor
    func perform() async throws -> some IntentResult {
        SystemEntry.shared.route = .newTask
        return .result()
    }
}

/// The share sheet's way in, for a shortcut: a screenshot on the Action button, say, goes in an assistant's message
/// box. Like the share sheet it sends nothing.
struct AddToMessageIntent: AppIntent {
    static let title = LocalizedStringResource("Add to input box", table: "AppIntents")
    static let description = IntentDescription(
        LocalizedStringResource(
            "Puts text and files in an assistant’s input box. Nothing is sent until you send it.", table: "AppIntents"
        )
    )
    static let supportedModes: IntentModes = .foreground

    @Parameter(title: LocalizedStringResource("Assistant", table: "AppIntents"))
    var assistant: AssistantEntity

    @Parameter(title: LocalizedStringResource("Text", table: "AppIntents"))
    var text: String?

    @Parameter(title: LocalizedStringResource("Files", table: "AppIntents"))
    var files: [IntentFile]?

    static var parameterSummary: some ParameterSummary {
        Summary("Add \(\.$text) and \(\.$files) to \(\.$assistant)", table: "AppIntents")
    }

    /// Off the main actor, as a shortcut may bring large files; they are copied on disk when they are there.
    func perform() async throws -> some IntentResult {
        let inbox = ShareInbox.shared
        let parcel = try inbox.newParcel()
        do {
            for (index, file) in (files ?? []).enumerated() {
                if let source = file.fileURL,
                    (try? parcel.place(source, named: file.filename, at: index, keepingSource: true)) != nil
                {
                    continue
                }
                try parcel.place(file.data, named: file.filename, at: index)
            }
            try inbox.commit(parcel, to: assistant.id, text: text ?? "")
        } catch {
            parcel.discard()
            throw error
        }
        await MainActor.run { SystemEntry.shared.route = .shared }
        return .result()
    }
}

/// Ready without any setting up: in Spotlight, in Shortcuts, by voice, and on the Action button.
struct GookoShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: OpenAssistantIntent(),
            phrases: ["Open \(\.$target) in \(.applicationName)", "Open an assistant in \(.applicationName)"],
            shortTitle: LocalizedStringResource("Open assistant", table: "AppIntents"), systemImageName: "bubble.left")
        AppShortcut(
            intent: NewTaskIntent(),
            phrases: ["New task in \(.applicationName)"],
            shortTitle: LocalizedStringResource("New task", table: "AppIntents"), systemImageName: "square.and.pencil")
        AppShortcut(
            intent: AddToMessageIntent(),
            phrases: ["Add to a message in \(.applicationName)"],
            shortTitle: LocalizedStringResource("Add to input box", table: "AppIntents"),
            systemImageName: "tray.and.arrow.down")
    }
}
