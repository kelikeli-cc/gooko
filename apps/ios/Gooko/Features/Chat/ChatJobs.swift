import SwiftUI

/// Over the composer while the conversation has background commands running, and gone with the last one: how many, and
/// a tap for which. Not while the person types: the keyboard leaves no room to spare.
struct ChatJobsPill: View {
    let appState: AppState
    let conversationId: String
    let running: Int
    let isTyping: Bool
    @State private var showJobs = false

    var body: some View {
        // Kept while its sheet is open: the last command may end under it.
        if (running > 0 && !isTyping) || showJobs {
            Button {
                showJobs = true
            } label: {
                HStack(spacing: 7) {
                    if running > 0 { QuietActivityDot().accessibilityHidden(true) }
                    Text(running > 0 ? L10n.plural("jobs.running", count: running) : L10n.t("jobs.title"))
                        .font(GookoFont.metaMedium)
                        .foregroundStyle(.secondary)
                        .contentTransition(.numericText())
                }
                .padding(.horizontal, 12)
                .frame(minHeight: GookoButton.pillMinHeight)
                .glassEffect(.regular.interactive(), in: .capsule)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.vertical, -7)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 14)
            .motionTransition(.opacity.combined(with: .scale(scale: 0.9, anchor: .bottomLeading)))
            .sheet(isPresented: $showJobs) {
                ChatJobsSheet(appState: appState, conversationId: conversationId)
            }
        }
    }
}

/// The conversation's background commands, followed while the sheet is open: each one's output is a tap away, and so is
/// stopping it.
private struct ChatJobsSheet: View {
    let appState: AppState
    let conversationId: String
    @Environment(\.dismiss) private var dismiss
    @State private var jobs: [BackgroundJob]?
    @State private var stopping: Set<String> = []
    /// Why there is no list yet.
    @State private var errorMessage: String?
    /// Why the last stop did not happen; there until the next one.
    @State private var stopError: String?
    /// Counts the stops, so a list asked for before one does not bring back what it stopped.
    @State private var stops = 0

    var body: some View {
        NavigationStack {
            List {
                if let errorMessage = stopError ?? errorMessage {
                    Text(errorMessage)
                        .font(GookoFont.meta)
                        .foregroundStyle(.red)
                }
                ForEach(jobs ?? []) { job in
                    NavigationLink(value: job.id) { ChatJobRow(job: job) }
                        .swipeActions(edge: .trailing) {
                            if job.isRunning {
                                Button(L10n.t("jobs.stop"), role: .destructive) { stop(job.id) }
                            }
                        }
                }
            }
            .listStyle(.insetGrouped)
            .overlay {
                if let jobs, jobs.isEmpty {
                    ContentUnavailableView(L10n.t("jobs.empty"), systemImage: "terminal")
                } else if jobs == nil && errorMessage == nil {
                    ProgressView()
                }
            }
            .animation(.snappy(duration: 0.2), value: jobs?.map(\.id))
            .navigationTitle(L10n.t("jobs.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(L10n.t("common.done")) { dismiss() }
                }
            }
            .navigationDestination(for: String.self) { id in
                if let job = jobs?.first(where: { $0.id == id }) {
                    ChatJobDetail(
                        job: job, stopping: stopping.contains(id), errorMessage: stopError, onStop: { stop(id) })
                } else {
                    ContentUnavailableView(L10n.t("jobs.empty"), systemImage: "terminal")
                }
            }
        }
        .presentationDetents([.medium, .large])
        .task {
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: .seconds(2.5))
            }
        }
    }

    private func load() async {
        let before = stops
        do {
            let fresh = try await request("list_jobs", [:])
            guard before == stops else { return }
            jobs = fresh
            errorMessage = nil
        } catch {
            // A list already here stays through a dropped connection.
            if !Task.isCancelled && jobs == nil { errorMessage = error.localizedDescription }
        }
    }

    private func stop(_ id: String) {
        guard stopping.insert(id).inserted else { return }
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        stopError = nil
        Task {
            do {
                let fresh = try await request("stop_job", ["jobId": .string(id)])
                stops += 1
                jobs = fresh
            } catch {
                stopError = error.localizedDescription
            }
            stopping.remove(id)
        }
    }

    private func request(_ method: String, _ params: [String: JSONValue]) async throws -> [BackgroundJob] {
        try await appState.fetch(
            BackgroundJobList.self, method: method,
            params: params.merging(["conversation": .string(conversationId)]) { $1 }
        ).jobs
    }
}

private struct ChatJobStatus: View {
    let job: BackgroundJob

    var body: some View {
        TimelineView(.periodic(from: .now, by: job.isRunning ? 1 : 3600)) { context in
            Text(job.status(now: context.date))
                .font(GookoFont.metaDigits)
                .foregroundStyle(job.failed ? .red : .secondary)
        }
    }
}

private struct ChatJobRow: View {
    let job: BackgroundJob

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(job.description)
                    .font(GookoFont.body)
                    .foregroundStyle(job.isRunning ? .primary : .secondary)
                    .lineLimit(1)
                Spacer(minLength: 0)
                ChatJobStatus(job: job).layoutPriority(1)
            }
            if job.isRunning, let line = job.lastLine {
                Text(line)
                    .font(GookoFont.metaMono)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}

private struct ChatJobDetail: View {
    let job: BackgroundJob
    let stopping: Bool
    let errorMessage: String?
    let onStop: () -> Void

    var body: some View {
        List {
            Section {
                Text(job.command)
                    .font(GookoFont.metaMono)
                    .textSelection(.enabled)
            } header: {
                HStack {
                    gookoSectionHeader(L10n.t("jobs.command"))
                    Spacer()
                    ChatJobStatus(job: job).textCase(nil)
                }
            }
            Section {
                Text(job.tail ?? L10n.t("jobs.noOutput"))
                    .font(job.tail == nil ? GookoFont.secondary : GookoFont.metaMono)
                    .foregroundStyle(job.tail == nil ? .secondary : .primary)
                    .textSelection(.enabled)
            } header: {
                gookoSectionHeader(L10n.t("jobs.output"))
            }
            if job.isRunning {
                Section {
                    Button(L10n.t("jobs.stop"), role: .destructive, action: onStop)
                        .font(GookoFont.body)
                        .disabled(stopping)
                } footer: {
                    if let errorMessage { Text(errorMessage).font(GookoFont.meta).foregroundStyle(.red) }
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(job.description)
        .navigationBarTitleDisplayMode(.inline)
    }
}
