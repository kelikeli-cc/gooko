import Foundation

/// Names the app knows for the ids tools are given: session and assistant titles, project names.
public struct StepNames: Sendable, Equatable {
    public var session: [String: String] = [:]
    public var assistant: [String: String] = [:]
    public var project: [String: String] = [:]
    public var routine: [String: String] = [:]

    public init(
        session: [String: String] = [:], assistant: [String: String] = [:], project: [String: String] = [:],
        routine: [String: String] = [:]
    ) {
        self.session = session; self.assistant = assistant; self.project = project; self.routine = routine
    }

    public init(conversations: [ConversationInfo], assistants: [AssistantInfo], projects: [ProjectInfo]) {
        session = Dictionary(conversations.map { ($0.id, $0.title) }) { first, _ in first }
        // "main" is the assistant every list starts with; it is a conversation, not an entry of the assistants list.
        assistant = Dictionary(assistants.map { ($0.id, $0.name) }) { first, _ in first }
        if let main = session["main"], assistant["main"] == nil { assistant["main"] = main }
        project = Dictionary(projects.map { ($0.id, $0.title) }) { first, _ in first }
    }

    public func name(_ ref: ToolStepLabel.Ref, _ id: String) -> String? {
        switch ref {
        case .session: session[id]
        case .assistant: assistant[id]
        case .project: project[id]
        case .routine: routine[id]
        }
    }
}

/// One quiet line for a tool call: a verb and what it acted on. The raw command stays behind the row.
/// The server words every call (`toolStepOf`, src/shared/tool-step.ts) and sends the label with it: `step` on a
/// `tool_call` part, on a running tool of a draft and on `tool_execution_start`. This app only says it in the reader's
/// language (test/fixtures/step-words.json, tool-words.json) and looks up the names of the ids it knows.
public struct ToolStepLabel: Sendable, Equatable, Codable {
    public enum Verb: String, Sendable, CaseIterable {
        case say, read, search, list, edit, write, run, script, findTool
        case listSessions, checkSession, createSession, addWorktree, messageSession, stopSession, archiveSession
        case listAssistants, checkAssistant, messageAssistant, messageMember, recall, research, designAvatars,
            setIdentity, setAvatar, saveAssistant, deleteAssistant
        case listRoutines, saveRoutine, deleteRoutine, runRoutine, checkRuns, checkRun, notify, markTimeSensitive, ask
        case listTasks, saveTask, closeTask, archiveTask, suggestTask, dismissSuggestion
        case startJob, checkJobs, waitJobs, stopJob
        case checkProject, updateProject, saveProject, removeProject, browseFolder, saveAction, deleteAction
        case listReminders, saveReminder, deleteReminder, listEvents, saveEvent, deleteEvent
        case listShortcuts, runShortcut
        case saveSkill, deleteSkill, updateUserContext, requestSecret, listSecrets, listMcp, saveMcp, removeMcp,
            browser, computer, listActions, requestUpdate, followPr, unfollowPr, mcp, tool
    }
    /// What a target's id names: the app shows the name it knows (a session's title…) and falls back to the id.
    public enum Ref: String, Sendable { case session, assistant, project, routine }
    public enum Group: String, Sendable { case read, search, list }
    /// What a described command does that a description must not hide.
    public enum Risk: String, Sendable {
        case delete, kill, push, discard, github, publish, admin, system

        var words: String {
            switch self {
            case .delete: L10n.t("tool.risk.delete")
            case .kill: L10n.t("tool.risk.kill")
            case .push: L10n.t("tool.risk.push")
            case .discard: L10n.t("tool.risk.discard")
            case .github: L10n.t("tool.risk.github")
            case .publish: L10n.t("tool.risk.publish")
            case .admin: L10n.t("tool.risk.admin")
            case .system: L10n.t("tool.risk.system")
            }
        }
    }

    /// What a call is busy with, said over a closed process block while it runs alone ("Running tests…").
    public enum Activity: String, Sendable, CaseIterable {
        case git, github, test, build, network, script, search, research, read, browse, edit, command, browser,
            computer, web, session, schedule, task, skill, config, notify, ask, generic
    }

    public let verb: Verb
    public let target: String?
    /// The target is an id of this kind.
    public let ref: Ref?
    /// The target is a name or a query, shown in quotes.
    public let quote: Bool
    /// Said before the target: an MCP server and its tool ("Slack · search channels"), or an unknown tool's name.
    public let subject: String?
    /// Adjacent finished steps of the same group are shown as one row.
    public let group: Group?
    /// Preparation the owner need not see once it worked: looking up a tool.
    public let minor: Bool
    public let risks: [Risk]
    public let activity: Activity

    public init(
        verb: Verb, target: String? = nil, ref: Ref? = nil, quote: Bool = false, subject: String? = nil,
        group: Group? = nil, minor: Bool = false, risks: [Risk] = [], activity: Activity = .generic
    ) {
        self.verb = verb
        self.target = target
        self.ref = ref
        self.quote = quote
        self.subject = subject
        self.group = group
        self.minor = minor
        self.risks = risks
        self.activity = activity
    }

    /// A call that came without a label: its name, as an unknown tool is said.
    public static func unlabeled(_ name: String) -> ToolStepLabel {
        ToolStepLabel(verb: .tool, subject: name.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    /// A label as the server sent it, nil when it is not one. A verb, risk or activity a newer server knows and this
    /// app does not reads as the plain form (an unknown tool, no risk, no activity): the row is still shown.
    public init?(wire: JSONValue?) {
        guard let record = wire?.objectValue, let verb = record["verb"]?.stringValue else { return nil }
        self.init(
            verb: Verb(rawValue: verb) ?? .tool,
            target: record["target"]?.stringValue,
            ref: record["ref"]?.stringValue.flatMap(Ref.init(rawValue:)),
            quote: record["quote"]?.boolValue ?? false,
            subject: record["subject"]?.stringValue,
            group: record["group"]?.stringValue.flatMap(Group.init(rawValue:)),
            minor: record["minor"]?.boolValue ?? false,
            risks: (record["risks"]?.arrayValue ?? []).compactMap { $0.stringValue.flatMap(Risk.init(rawValue:)) },
            activity: record["activity"]?.stringValue.flatMap(Activity.init(rawValue:)) ?? .generic
        )
    }

    /// The label as it goes on the wire: no field that says nothing.
    public var wire: JSONValue {
        var record: [String: JSONValue] = ["verb": .string(verb.rawValue), "activity": .string(activity.rawValue)]
        if let target { record["target"] = .string(target) }
        if let ref { record["ref"] = .string(ref.rawValue) }
        if quote { record["quote"] = .bool(true) }
        if let subject { record["subject"] = .string(subject) }
        if let group { record["group"] = .string(group.rawValue) }
        if minor { record["minor"] = .bool(true) }
        if !risks.isEmpty { record["risks"] = .array(risks.map { .string($0.rawValue) }) }
        return .object(record)
    }

    public init(from decoder: Decoder) throws {
        guard let label = ToolStepLabel(wire: try JSONValue(from: decoder)) else {
            throw DecodingError.dataCorrupted(
                DecodingError.Context(codingPath: decoder.codingPath, debugDescription: "A step label has a verb"))
        }
        self = label
    }

    public func encode(to encoder: Encoder) throws { try wire.encode(to: encoder) }

    public var text: String { text(running: false) }

    /// The step's line: "正在运行 …" / "Running …" while running, "运行 …" / "Run …" once finished.
    public func text(running: Bool, names: StepNames = StepNames()) -> String {
        let text = verb == .say ? target ?? "" : Self.text(verb: verb, target: shownTarget(names), running: running)
        guard !risks.isEmpty else { return text }
        // Set apart as on the desktop: a comma would read as more of the description it is shown beside.
        let joinedRisks = risks.map(\.words).joined(separator: L10n.t("tool.listSeparator"))
        return "\(text) · \(joinedRisks)"
    }

    /// The step's own target. Reads, listings, searches and scripts list what they acted on joined by "、"
    /// (src/shared/shell-steps.ts): said with the reader's joiner. Names and commands stay as written.
    public var listedTarget: String {
        let raw = target ?? ""
        guard ref == nil, !quote, [.read, .list, .search, .script].contains(verb) else { return raw }
        return raw.replacingOccurrences(of: "、", with: L10n.t("tool.listSeparator"))
    }

    /// What the step acted on: an id as the name the app knows, names quoted, at most 60 characters.
    public func shownTarget(_ names: StepNames = StepNames()) -> String {
        let raw = listedTarget
        let name = Self.cut(ref.flatMap { names.name($0, raw) } ?? raw, 60)
        if name.isEmpty { return subject ?? "" }
        if quote {
            let quoted = L10n.t("tool.quoteFormat", name)
            if let subject, !subject.isEmpty {
                return L10n.currentLanguage == .en ? "\(subject) \(quoted)" : "\(subject)\(quoted)"
            }
            return quoted
        }
        return subject.map { "\($0) \(name)" } ?? name
    }

    /// A verb with a plain target, as the merged rows say it ("读取 a.ts、b.ts" / "Read a.ts, b.ts").
    public static func text(verb: Verb, target: String, running: Bool = false) -> String {
        if verb == .say { return target }
        let template = words(verb, running: running)
        let text = template.contains("%@") ? String(format: template, locale: L10n.currentLocale, target) : template
        let trimmed = text.trimmingCharacters(in: .whitespaces)
        if trimmed.hasSuffix("：") || trimmed.hasSuffix(":") {
            return String(trimmed.dropLast())
        }
        return trimmed
    }

    /// A verb's words, running or done, from Localizable.strings (tool.verb.<verb>.running|done; %@ is the target).
    static func words(_ verb: Verb, running isRunning: Bool) -> String {
        L10n.t("tool.verb.\(verb.rawValue).\(isRunning ? "running" : "done")")
    }

    /// What the header of a closed process block says while this call runs alone: what it is busy with, or the
    /// tool's name when the server knows no kind for it.
    public func runningHeadline(name: String) -> String {
        switch activity {
        case .git: return L10n.t("tool.live.git")
        case .github: return L10n.t("tool.live.github")
        case .test: return L10n.t("tool.live.test")
        case .build: return L10n.t("tool.live.build")
        case .network: return L10n.t("tool.live.network")
        case .script: return L10n.t("tool.live.script")
        case .search: return L10n.t("tool.live.search")
        case .research: return L10n.t("tool.live.research")
        case .read: return L10n.t("tool.live.readFile")
        case .browse: return L10n.t("tool.live.browseDir")
        case .edit: return L10n.t("tool.live.editFile")
        case .command: return L10n.t("tool.live.command")
        case .browser: return L10n.t("tool.live.browser")
        case .computer: return L10n.t("tool.live.computer")
        case .web: return L10n.t("tool.live.web")
        case .session: return L10n.t("tool.live.session")
        case .schedule: return L10n.t("tool.live.routine")
        case .task: return L10n.t("tool.live.task")
        case .skill: return L10n.t("tool.live.skill")
        case .config: return L10n.t("tool.live.config")
        case .notify: return L10n.t("tool.live.notify")
        case .ask: return L10n.t("tool.live.waitConfirm")
        case .generic:
            let cleaned = name.trimmingCharacters(in: .whitespacesAndNewlines)
            return cleaned.isEmpty ? L10n.t("tool.live.toolGeneric") : L10n.t("tool.live.toolNamed", cleaned)
        }
    }

    /// The raw input behind a row: the command for a shell call, the script for codemode, otherwise the arguments.
    public static func rawInput(_ args: JSONValue?) -> String {
        if let text = args?.stringValue { return text }
        if let command = field(args?.objectValue, ["command", "cmd"]) { return command }
        guard let args, let data = try? encoder.encode(args), let text = String(data: data, encoding: .utf8) else {
            return ""
        }
        return text == "{}" ? "" : text
    }

    private static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return encoder
    }()

    private static func cut(_ text: String, _ max: Int) -> String {
        text.count > max ? "\(text.prefix(max - 1))…" : text
    }

    private static func field(_ record: [String: JSONValue]?, _ keys: [String]) -> String? {
        guard let record else { return nil }
        for key in keys {
            if let value = record[key]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty {
                return value
            }
        }
        return nil
    }
}
