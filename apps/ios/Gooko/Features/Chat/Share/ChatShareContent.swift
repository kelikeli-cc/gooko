import Foundation

/// A message as it stands in a shared image: the person's question or the final answer, without the thinking, the
/// steps, the time a turn took, its quick replies or anyone's name.
enum ChatShareContent: Sendable, Equatable {
    case question(text: String, files: [FileObject], answers: [AnsweredItem], quote: String?)
    /// `answers`: what the person chose on the cards the reply asked with.
    case answer(markdown: String, files: [String: FileObject], answers: [AnsweredItem])

    init?(_ row: ChatRow) {
        switch row.shareRole {
        case .none, .divider: return nil
        case .question, .answer, .alone: break
        }
        switch row.kind {
        case .user(let text, let files, let answers, _, let quote):
            self = .question(
                text: ChatSharePaths.hidden(in: text), files: files, answers: answers,
                quote: quote.map { ChatSharePaths.hidden(in: $0.line) })
        case .assistant(_, _, _, let files, _, _, _, _):
            self = .answer(
                markdown: ChatSharePaths.hidden(in: row.finalAnswer), files: files, answers: row.decisionAnswers)
        case .routineResult(_, let body):
            self = .answer(markdown: ChatSharePaths.hidden(in: body), files: [:], answers: [])
        case .notice, .trigger, .runResultCards, .compaction, .thinking:
            return nil
        }
    }
}

// MARK: - What can be chosen

extension ChatRow {
    enum ShareRole: Equatable {
        /// Something the person sent.
        case question
        /// A finished reply, to the questions right before it.
        case answer
        /// A finished message nobody asked for: what a trigger started, a routine's report.
        case alone
        /// Not to be chosen, and what comes after it does not answer what comes before: a reply still being written, a
        /// turn that ended without one, an event that started a turn.
        case divider
        /// Not to be chosen (a line about the conversation, a message still on its way).
        case none
    }

    var shareRole: ShareRole {
        switch kind {
        case .user(let text, let files, let answers, _, _):
            let isEmpty = text.isEmpty && files.isEmpty && answers.isEmpty
            return isEmpty || pendingNote != nil || id.hasPrefix("sending-") ? .none : .question
        case .assistant(_, _, _, _, let streaming, _, _, let triggers):
            guard settled, !streaming, !finalAnswer.isEmpty else { return .divider }
            return triggers.isEmpty ? .answer : .alone
        case .routineResult(_, let body): return body.isEmpty ? .none : .alone
        case .trigger, .thinking: return .divider
        case .notice, .runResultCards, .compaction: return .none
        }
    }

    var isShareable: Bool { ![.divider, .none].contains(shareRole) }

    /// What a turn wrote after its last step. Text between its steps is part of its process (`foldFinishedSegments`).
    fileprivate var finalAnswer: String {
        guard case .assistant(let segments, _, _, _, _, _, _, _) = kind else { return "" }
        return segments.compactMap { segment -> String? in
            guard case .text(_, let markdown) = segment else { return nil }
            let trimmed = markdown.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : trimmed
        }.joined(separator: "\n\n")
    }

    /// What is chosen when `id` is shared: a question with its answer, the same ones from either of them. Questions sent
    /// one after the other were answered together. A message nobody asked for is by itself.
    static func shareGroup(of id: String, in rows: [ChatRow]) -> Set<String> {
        var questions: Set<String> = []
        for row in rows {
            switch row.shareRole {
            case .question:
                questions.insert(row.id)
            case .answer:
                let group = questions.union([row.id])
                if group.contains(id) { return group }
                questions = []
            case .alone:
                if row.id == id { return [id] }
                if questions.contains(id) { return questions }
                questions = []
            case .divider:
                if questions.contains(id) { return questions }
                questions = []
            case .none: continue
            }
        }
        return questions.contains(id) ? questions : []
    }
}

// MARK: - Paths

/// Paths of the computer Gooko runs on name its account and folders: an image for others shows only the file's name, and
/// `~` for the home folder in code, where the rest of the line still has to make sense.
enum ChatSharePaths {
    /// Addresses first, so that a path inside one is left alone: a picture is loaded by it.
    private static let pattern = try! NSRegularExpression(
        pattern: #"(?:gooko|https?)://[^\s)>\]"']+"#
            + #"|(?<![A-Za-z0-9_./~-])(?:file://)?(/(?:Users|home)/[^/\s`"'<>()\[\]|*，。；：、！？（）「」]+)"#
            + #"((?:/[^/\s`"'<>()\[\]|*，。；：、！？（）「」]*)*)"#)

    static func hidden(in markdown: String) -> String {
        guard markdown.contains("/Users/") || markdown.contains("/home/") else { return markdown }
        var fence: String?
        return markdown.components(separatedBy: "\n").map { line in
            let inside = fence != nil
            fence = GookoURI.nextFence(fence, line)
            return hidden(inLine: line, isCode: inside && fence != nil)
        }.joined(separator: "\n")
    }

    private static func hidden(inLine line: String, isCode: Bool) -> String {
        let source = line as NSString
        let result = NSMutableString(string: line)
        for match in pattern.matches(in: line, range: NSRange(location: 0, length: source.length)).reversed()
        where match.range(at: 1).location != NSNotFound {
            let rest = source.substring(with: match.range(at: 2))
            let name = rest.split(separator: "/").last.map(String.init)
            result.replaceCharacters(in: match.range, with: isCode ? "~" + rest : name ?? "~")
        }
        return result as String
    }
}
