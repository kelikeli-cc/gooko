import Foundation

// The turn still running: how its stored part and the live draft share one timeline (Desktop `AssistantTurnItem`).

extension ChatRow {
    /// The turn still running, as Desktop draws it. A stored tool call without a result is running, not cut; the draft's
    /// run of it (`draft-tool-<callId>`, with its output line) takes the stored call's place instead of a row of its own,
    /// under the thought the stored call followed. A call whose result is stored is over, whatever the draft still says.
    /// The draft's first block of steps continues the stored turn's last one, so the timeline keeps every step and stays
    /// open between rounds instead of folding each time a thought or a tool starts. The rest of the draft stays the draft.
    static func liveTurn(_ segments: [TurnSegment], draft: [TurnSegment]) -> (
        stored: [TurnSegment], draft: [TurnSegment]
    ) {
        let draftPrefix = "draft-tool-"
        // The draft's run of each call, under the stored call's id (an opened row stays open once the call ends).
        var runs: [String: ProcessStep] = [:]
        for case .process(_, let steps) in draft {
            for case .tool(let id, let name, let summary, let isError, let output, true, let detail) in steps
            where id.hasPrefix(draftPrefix) {
                let callId = String(id.dropFirst(draftPrefix.count))
                runs[callId] = .tool(
                    id: callId, name: name, summary: summary, isError: isError, output: output, isRunning: true,
                    detail: detail)
            }
        }
        var storedCalls = Set<String>()
        var stored: [TurnSegment] = segments.map { segment in
            guard case .process(let id, let steps) = segment else { return segment }
            return .process(
                id: id,
                steps: steps.map { step in
                    guard case .tool(let callId, let name, let summary, let isError, let output, _, let detail) = step
                    else { return step }
                    storedCalls.insert(callId)
                    // The result can be stored before the word that the tool ended: the stored step says more.
                    guard let detail, detail.unanswered else { return step }
                    if case .tool(_, let runName, let runSummary, let runError, let runOutput, _, let run?)? = runs[
                        callId]
                    {
                        return .tool(
                            id: callId, name: runName, summary: runSummary, isError: runError, output: runOutput,
                            isRunning: true,
                            detail: ToolStepDetail(
                                label: run.label, input: run.input, tail: run.tail, startedAt: run.startedAt,
                                thought: detail.thought, thoughtMs: detail.thoughtMs))
                    }
                    let running = ToolStepDetail(
                        label: detail.label, input: detail.input, tail: detail.tail, startedAt: detail.startedAt,
                        durationMs: detail.durationMs, thought: detail.thought, thoughtMs: detail.thoughtMs)
                    return .tool(
                        id: callId, name: name, summary: summary, isError: isError, output: output, isRunning: true,
                        detail: running)
                })
        }
        // The draft's runs of stored calls are drawn in the stored turn; a block left without steps goes.
        var rest: [TurnSegment] = draft.compactMap { segment in
            guard case .process(let id, let steps) = segment else { return segment }
            let kept = steps.filter { step in
                guard case .tool(let id, _, _, _, _, _, _) = step, id.hasPrefix(draftPrefix) else { return true }
                return !storedCalls.contains(String(id.dropFirst(draftPrefix.count)))
            }
            return kept.isEmpty ? nil : .process(id: id, steps: kept)
        }
        if case .process(let lastId, let lastSteps) = stored.last, case .process(_, let next) = rest.first {
            stored[stored.count - 1] = .process(id: lastId, steps: lastSteps + next)
            rest.removeFirst()
        }
        return (stored, rest)
    }
}
