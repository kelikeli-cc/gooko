import SwiftUI

/// "+340 −20", in green and red.
struct DiffCounts: View {
    let added: Int
    let removed: Int

    var body: some View {
        HStack(spacing: 5) {
            if added > 0 { Text("+\(added)").foregroundStyle(Color(uiColor: Palette.ok)) }
            if removed > 0 { Text("−\(removed)").foregroundStyle(Color(uiColor: Palette.danger)) }
        }
        .font(GookoFont.metaDigits)
        .fixedSize()
    }
}

/// The files a session changed, each one's lines a tap away.
struct SessionChangesView: View {
    let appState: AppState
    let conversationId: String
    let scope: SessionDiff.Scope
    let title: String
    let diff: SessionDiff

    var body: some View {
        List(Array(diff.files.enumerated()), id: \.element.id) { index, file in
            NavigationLink {
                FileChangesView(
                    appState: appState, conversationId: conversationId, scope: scope, files: diff.files, index: index)
            } label: {
                HStack(spacing: 10) {
                    Text(file.mark)
                        .font(GookoFont.metaMonoSemibold)
                        .foregroundStyle(markColor(file.mark))
                        .frame(width: 14)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(file.name)
                            .font(GookoFont.body)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        if !file.folder.isEmpty {
                            Text(file.folder)
                                .font(GookoFont.meta)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.head)
                        }
                    }
                    Spacer(minLength: 6)
                    if file.binary == true {
                        Text("BIN").font(GookoFont.metaMono).foregroundStyle(.secondary)
                    } else {
                        DiffCounts(added: file.added, removed: file.removed)
                    }
                }
            }
        }
        .listStyle(.plain)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func markColor(_ mark: String) -> Color {
        switch mark {
        case "A": Color(uiColor: Palette.ok)
        case "D": Color(uiColor: Palette.danger)
        default: .secondary
        }
    }
}

/// One file's changed lines, long ones wrapped (nothing to scroll sideways), with the next file a tap away as Mail has
/// the next message.
private struct FileChangesView: View {
    let appState: AppState
    let conversationId: String
    let scope: SessionDiff.Scope
    let files: [SessionDiff.File]
    @State var index: Int
    @State private var lines: [DiffLine] = []
    @State private var note: String?
    @State private var loading = true
    @State private var failed = false
    @State private var retries = 0
    /// Of the longest line number.
    @State private var digits = 2
    @ScaledMetric(relativeTo: .caption) private var digitWidth: CGFloat = 7.5

    private var file: SessionDiff.File { files[index] }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(lines) { line in
                    DiffLineRow(line: line, gutter: CGFloat(digits) * digitWidth)
                }
                if let note {
                    Text(note)
                        .font(GookoFont.meta)
                        .foregroundStyle(.secondary)
                        .padding(16)
                }
            }
            .padding(.vertical, 8)
        }
        // A new file starts at its top.
        .id(index)
        .overlay { if loading { ProgressView() } }
        .navigationTitle(file.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if files.count > 1 {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button {
                        index -= 1
                    } label: {
                        Image(systemName: "chevron.up")
                    }
                    .disabled(index == 0)
                    .accessibilityLabel(L10n.t("changes.previousFile"))
                    Button {
                        index += 1
                    } label: {
                        Image(systemName: "chevron.down")
                    }
                    .disabled(index == files.count - 1)
                    .accessibilityLabel(L10n.t("changes.nextFile"))
                }
            }
        }
        .task(id: [index, retries]) { await load() }
        .onChange(of: appState.connectionStatus == .connected) { _, connected in
            if connected && failed { retries += 1 }
        }
    }

    private func load() async {
        lines = []
        note = nil
        failed = false
        loading = true
        do {
            let diff = try await appState.fetch(
                SessionDiff.self, method: "session_diff",
                params: [
                    "conversation": .string(conversationId), "scope": .string(scope.rawValue),
                    "file": .string(file.path), "fileOnly": .bool(true),
                ])
            guard !Task.isCancelled else { return }
            if diff.selectedFile != file.path {
                // Committed or undone since the list was made: the host answers with another file.
                note = L10n.t("changes.gone")
            } else if diff.binary == true {
                note = L10n.t("changes.binary")
            } else {
                let patch = diff.patch ?? ""
                let parsed = await Task.detached { DiffLine.parse(patch) }.value
                guard !Task.isCancelled else { return }
                let widest = parsed.lazy.compactMap(\.number).max() ?? 0
                digits = max(2, String(widest).count)
                lines = parsed
                note = lines.isEmpty ? L10n.t("changes.empty") : diff.truncated == true ? L10n.t("changes.cut") : nil
            }
        } catch {
            guard !Task.isCancelled else { return }
            note = error.localizedDescription
            failed = true
        }
        loading = false
    }
}

private struct DiffLineRow: View {
    let line: DiffLine
    let gutter: CGFloat

    var body: some View {
        switch line.kind {
        case .gap:
            HStack(spacing: 8) {
                Text("⋯").frame(width: gutter, alignment: .trailing)
                Text(line.text).lineLimit(1)
            }
            .font(GookoFont.badgeMono)
            .foregroundStyle(.secondary)
            .padding(.leading, 10)
            .padding(.trailing, 14)
            .padding(.vertical, 8)
        case .note:
            Text(line.text)
                .font(GookoFont.badgeMono)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 16)
                .padding(.vertical, 3)
        case .added, .removed, .context:
            let code = line.wrapping
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(line.number.map(String.init) ?? "")
                    .foregroundStyle(tint ?? .secondary)
                    .frame(width: gutter, alignment: .trailing)
                    .accessibilityHidden(true)
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    Text(sign).foregroundStyle(tint ?? .secondary)
                    HStack(alignment: .firstTextBaseline, spacing: 0) {
                        Text(code.indent)
                        Text(code.text)
                            .accessibilityLabel(line.text)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .foregroundStyle(.primary)
                }
            }
            .font(GookoFont.badgeMono)
            .padding(.leading, 10)
            .padding(.trailing, 14)
            .padding(.vertical, 1.5)
            .background(tint?.opacity(0.13) ?? .clear)
            .accessibilityElement(children: .combine)
        }
    }

    private var sign: String {
        switch line.kind {
        case .added: "+"
        case .removed: "−"
        default: " "
        }
    }

    private var tint: Color? {
        switch line.kind {
        case .added: Color(uiColor: Palette.ok)
        case .removed: Color(uiColor: Palette.danger)
        default: nil
        }
    }
}
