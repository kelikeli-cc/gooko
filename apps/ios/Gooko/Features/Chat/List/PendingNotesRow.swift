import Foundation

/// What happened in the background that the assistant has not read yet (a session it handed out stopped, a routine
/// found something): the same quiet line the notes become once it reads them, at the end of the conversation, marked
/// unread. Server `fitPendingNotes` already filters visibility and strips session slugs / image markup.
enum PendingNotesRow {
    /// `assistantName` nil: a coding session, which takes its notes with the person's next message.
    static func row(_ notes: [PendingNoteSummary], assistantName: String?) -> ChatRow? {
        guard let latest = notes.last else { return nil }
        let time = { (note: PendingNoteSummary) in
            Date(timeIntervalSince1970: note.createdAt / 1000)
                .formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits))
        }
        let body = notes.map { "**\(time($0))** \(line($0))" }.joined(separator: "\n\n")
        // The first routine's note names its routine, as the notes do once handed over (`TimelinePolicy.noticeHeadline`).
        let finding = notes.lazy.compactMap { note -> ProjectedNotesFinding? in
            let text = firstSentence(clean(note.text))
            guard let routine = note.routine, !text.isEmpty else { return nil }
            return ProjectedNotesFinding(title: routine, text: text)
        }.first
        return ChatRow(
            id: "pending-notes",
            kind: .notice(
                title: TimelinePolicy.noticeHeadline(finding: finding, member: nil, count: notes.count),
                preview: firstSentence(clean(latest.text)),
                body: body,
                count: notes.count,
                tag: assistantName.map { L10n.t("chat.row.unreadBy", $0) } ?? L10n.t("chat.row.notesNextMessage")
            ),
            gapAbove: 14
        )
    }

    /// One note's line: a routine's note after its routine's name.
    static func line(_ note: PendingNoteSummary) -> String {
        guard let routine = note.routine else { return clean(note.text) }
        return "\(routine)\(L10n.currentLanguage == .en ? ": " : "：")\(clean(note.text))"
    }

    /// Normalizes whitespace for single-line note display.
    static func clean(_ text: String) -> String {
        text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// Up to the first full stop outside 「」 (a session's title can have its own), at most 64 characters.
    static func firstSentence(_ text: String) -> String {
        var depth = 0
        var end = text.endIndex
        for index in text.indices {
            let ch = text[index]
            if ch == "「" {
                depth += 1
            } else if ch == "」" {
                depth = max(0, depth - 1)
            } else if depth == 0, ch == "。" || ch == "；" {
                end = index
                break
            }
        }
        let sentence = text[..<end].trimmingCharacters(in: .whitespaces)
        let result = sentence.isEmpty ? text : sentence
        return result.count > 64 ? "\(result.prefix(63))…" : result
    }
}
