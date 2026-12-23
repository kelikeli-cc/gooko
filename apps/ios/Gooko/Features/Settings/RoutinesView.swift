import SwiftUI

private enum RoutineText {
    /// "明天 09:45", "12月28日 10:00": the day by name when it is near, with the year only when it is another one.
    static func when(_ ms: Double, now: Date = Date()) -> String {
        let date = Date(timeIntervalSince1970: ms / 1000)
        let calendar = TaskDate.gregorianCalendar()
        let days = calendar.dateComponents(
            [.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: date)
        ).day
        let time = date.formatted(.dateTime.hour().minute().locale(L10n.currentLocale))
        switch days {
        case 0: return "\(L10n.t("routines.today")) \(time)"
        case 1: return "\(L10n.t("routines.tomorrow")) \(time)"
        case -1: return "\(L10n.t("routines.yesterday")) \(time)"
        default: break
        }
        let day = Date.FormatStyle.dateTime.month(.abbreviated).day().locale(L10n.currentLocale)
        let sameYear = calendar.isDate(date, equalTo: now, toGranularity: .year)
        return "\(date.formatted(sameYear ? day : day.year())) \(time)"
    }

    static func outcome(_ status: String) -> String {
        switch status {
        case "running": L10n.t("routines.running")
        case "notified": L10n.t("routines.notified")
        case "skipped": L10n.t("routines.skipped")
        case "blocked": L10n.t("routines.blocked")
        case "error": L10n.t("common.failed")
        default: L10n.t("common.done")
        }
    }
}

/// Settings → Scheduled tasks: what runs by itself and when next; a tap for its switch and its runs. Making and changing
/// one is asked of an assistant.
struct RoutinesView: View {
    let appState: AppState
    @State private var routines: [Routine]?
    /// Everything on hold, from the desktop app: nothing here runs by itself.
    @State private var allPaused = false
    @State private var errorMessage: String?

    var body: some View {
        let now = Date()
        let all = routines ?? []
        let ended = all.filter { $0.hasEnded(now: now) }
        List {
            if let errorMessage {
                Text(errorMessage)
                    .font(GookoFont.meta)
                    .foregroundStyle(AlertTone.failed.ink)
            }
            section(
                all.filter { $0.enabled || $0.isRunning }.sorted {
                    ($0.nextRunAt ?? .infinity) < ($1.nextRunAt ?? .infinity)
                },
                footer: allPaused ? L10n.t("routines.allPaused") : nil)
            section(
                all.filter { !$0.enabled && !$0.isRunning && !$0.hasEnded(now: now) }, header: L10n.t("routines.paused")
            )
            section(ended, header: L10n.t("routines.ended"))
        }
        .listStyle(.insetGrouped)
        .overlay {
            if routines == nil && errorMessage == nil {
                ProgressView()
            } else if routines?.isEmpty == true {
                ContentUnavailableView(
                    L10n.t("routines.empty"), systemImage: "clock", description: Text(L10n.t("routines.emptyHint")))
            }
        }
        .navigationTitle(L10n.t("routines.title"))
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        // Also on the way back from one (its switch may have moved there), and when the connection is back.
        .task(id: appState.connectionStatus == .connected) { await load() }
    }

    @ViewBuilder
    private func section(_ rows: [Routine], header: String? = nil, footer: String? = nil)
        -> some View
    {
        if !rows.isEmpty {
            Section {
                ForEach(rows) { routine in
                    NavigationLink {
                        RoutineDetailView(appState: appState, routine: routine, allPaused: allPaused)
                    } label: {
                        row(routine)
                    }
                }
            } header: {
                if let header { gookoSectionHeader(header) }
            } footer: {
                if let footer { Text(footer).font(GookoFont.meta) }
            }
        }
    }

    private func row(_ routine: Routine) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(routine.name)
                .font(GookoFont.body)
                .foregroundStyle(routine.enabled ? .primary : .secondary)
                .lineLimit(1)
            Spacer(minLength: 0)
            if let state = state(routine) {
                Text(state)
                    .font(GookoFont.secondaryDigits)
                    .foregroundStyle(routine.enabled && routine.lastFailed ? AlertTone.failed.ink : .secondary)
                    .lineLimit(1)
                    .layoutPriority(1)
            }
        }
        .frame(minHeight: 24)
    }

    /// Of one that is on: that its last run failed, or when it runs next.
    private func state(_ routine: Routine) -> String? {
        if routine.isRunning { return L10n.t("routines.running") }
        guard routine.enabled else { return nil }
        if routine.lastFailed { return L10n.t("routines.lastFailed") }
        return allPaused ? nil : routine.nextRunAt.map { RoutineText.when($0) }
    }

    private func load() async {
        do {
            async let list = appState.fetch(RoutineList.self, method: "list_schedules")
            async let settings = appState.request(method: "get_settings")
            routines = try await list.schedules
            allPaused = (try? await settings)?["routinesPaused"]?.boolValue == true
            errorMessage = nil
        } catch {
            if routines == nil && !Task.isCancelled { errorMessage = error.localizedDescription }
        }
    }
}

private struct RoutineDetailView: View {
    let appState: AppState
    @State var routine: Routine
    let allPaused: Bool
    @State private var runs: [RoutineRun]?
    /// "Run now" was tapped: the newest run at that moment. The one asked for may wait for another task's to finish.
    @State private var askedAfter: Int?
    @State private var switching = false
    @State private var errorMessage: String?

    private var newestRun: Int { runs?.first?.id ?? 0 }
    private var isRunning: Bool { askedAfter == newestRun || routine.isRunning || runs?.first?.status == "running" }

    var body: some View {
        List {
            Section {
                if !routine.hasEnded(now: Date()) && routine.kind != "manual" {
                    Toggle(
                        L10n.t("routines.enabled"),
                        isOn: Binding(get: { routine.enabled }, set: { on in Task { await set(on) } })
                    )
                    .font(GookoFont.body)
                    .disabled(switching)
                }
                Button {
                    Task { await runNow() }
                } label: {
                    HStack {
                        Text(L10n.t(isRunning ? "routines.running" : "routines.runNow"))
                        Spacer()
                        if isRunning { ProgressView().controlSize(.small) }
                    }
                    .font(GookoFont.body)
                }
                .disabled(isRunning || runs == nil)
            } footer: {
                if let errorMessage {
                    Text(errorMessage).font(GookoFont.meta).foregroundStyle(AlertTone.failed.ink)
                } else if routine.enabled && allPaused {
                    Text(L10n.t("routines.allPaused")).font(GookoFont.meta)
                } else if routine.enabled, let upcoming = routine.upcoming, !upcoming.isEmpty {
                    // Two in a row say how often, too.
                    let times = upcoming.prefix(2).map { RoutineText.when($0) }
                    Text(L10n.t("routines.upcoming", times.joined(separator: L10n.t("tool.listSeparator"))))
                        .font(GookoFont.metaDigits)
                }
            }
            Section {
                if let runs {
                    if runs.isEmpty {
                        Text(L10n.t("routines.noRuns"))
                            .font(GookoFont.secondary)
                            .foregroundStyle(.secondary)
                    }
                    ForEach(RoutineRun.grouped(runs), id: \.run.id) { run, count in
                        if run.status == "running" || run.status == "skipped" {
                            runRow(run, count: count)
                        } else {
                            NavigationLink {
                                RoutineResultView(appState: appState, run: run)
                            } label: {
                                runRow(run, count: count)
                            }
                        }
                    }
                } else {
                    ProgressView().frame(maxWidth: .infinity)
                }
            } header: {
                gookoSectionHeader(L10n.t("routines.recentRuns"))
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(routine.name)
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        // Follows a run while one is going.
        .task(id: [isRunning, appState.connectionStatus == .connected]) {
            // What was asked for may be lost with the host; its list says when the connection is back.
            if appState.connectionStatus != .connected { askedAfter = nil }
            repeat {
                await load()
                try? await Task.sleep(for: .seconds(2.5))
            } while !Task.isCancelled && isRunning
        }
    }

    private func runRow(_ run: RoutineRun, count: Int) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline) {
                Text(RoutineText.when(run.startedAt))
                    .font(GookoFont.secondaryDigits)
                Spacer(minLength: 8)
                Text(count > 1 ? L10n.t("routines.skippedTimes", count) : RoutineText.outcome(run.status))
                    .font(GookoFont.meta)
                    .foregroundStyle(
                        run.status == "error"
                            ? AlertTone.failed.ink : run.status == "blocked" ? AlertTone.waiting.ink : .secondary)
            }
            if let summary = run.summary, !summary.isEmpty, run.status != "skipped" {
                Text(MarkdownPlainText.strip(summary))
                    .font(GookoFont.meta)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
        }
    }

    private func load() async {
        let id: [String: JSONValue] = ["id": .string(routine.id)]
        do {
            async let list = appState.fetch(RoutineList.self, method: "list_schedules")
            async let past = appState.fetch(RoutineRunList.self, method: "schedule_runs", params: id)
            let (all, recent) = try await (list.schedules, past.runs)
            guard !Task.isCancelled else { return }
            if let fresh = all.first(where: { $0.id == routine.id }) {
                if !switching { routine = fresh }
            } else {
                askedAfter = nil
            }
            if runs == nil { errorMessage = nil }
            runs = recent
        } catch {
            if runs == nil && !Task.isCancelled { errorMessage = error.localizedDescription }
        }
    }

    private func set(_ enabled: Bool) async {
        // The switch moves at once, and back if the host did not take it.
        switching = true
        routine.enabled = enabled
        if await !act("set_schedule_enabled", ["enabled": .bool(enabled)]) { routine.enabled = !enabled }
        switching = false
        await load()
    }

    private func runNow() async {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        // Followed from here by the task above.
        askedAfter = newestRun
        if await !act("run_schedule", [:]) { askedAfter = nil }
    }

    /// Whether the host took it.
    private func act(_ method: String, _ params: [String: JSONValue]) async -> Bool {
        errorMessage = nil
        do {
            _ = try await appState.request(
                method: method, params: params.merging(["id": .string(routine.id)]) { $1 })
            return true
        } catch {
            errorMessage = error.localizedDescription
            return false
        }
    }
}

/// What one run came to, in full.
private struct RoutineResultView: View {
    let appState: AppState
    let run: RoutineRun
    @State private var text: String?

    var body: some View {
        ScrollView {
            Text(styled(text ?? run.summary ?? ""))
                .font(GookoFont.secondary)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(16)
        }
        .navigationTitle(RoutineText.when(run.startedAt))
        .navigationBarTitleDisplayMode(.inline)
        .task {
            let answer = try? await appState.fetch(
                RoutineRunAnswer.self, method: "schedule_run", params: ["run": .number(Double(run.id))])
            text = answer?.run.result
        }
    }

    private func styled(_ markdown: String) -> AttributedString {
        // Without the hidden notes a result may carry for the app.
        let markdown = markdown.replacing(/<!--gooko:[\s\S]*?-->/, with: "")
        return
            (try? AttributedString(
                markdown: markdown, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(markdown)
    }
}
