import UIKit

extension ChatRow {
    struct LinkedDecisionAnswers {
        let absorbedUserIndices: Set<Int>
        let answersByAssistantIndex: [Int: [AnsweredItem]]
        let absorbedIdsByAssistantIndex: [Int: [String]]
    }

    /// Pairs pure card-answer `.user` items with their immediately preceding asking `.assistant` item so the timeline
    /// renders one continuous inline receipt instead of a separate right-hand answer bubble. Never jumps across
    /// intervening notices/compactions and never attaches to an unrelated turn without `ask_user`. What a turn's cards
    /// got while it waited on them comes first: no message of the person's carries it.
    static func linkDecisionAnswers(_ items: [DisplayItem]) -> LinkedDecisionAnswers {
        var absorbedUserIndices = Set<Int>()
        var answersByAssistantIndex: [Int: [AnsweredItem]] = [:]
        var absorbedIdsByAssistantIndex: [Int: [String]] = [:]
        for index in items.indices {
            guard case .assistant(_, _, _, _, _, _, _, _, let asks) = items[index], asks.asked else {
                continue
            }
            if !asks.answered.isEmpty { answersByAssistantIndex[index] = asks.answered }
            let next = index + 1
            guard next < items.count,
                case .user(let userId, _, let files, let answers, let sender, _, _) = items[next],
                !answers.isEmpty, files.isEmpty, sender == nil
            else { continue }
            answersByAssistantIndex[index] = asks.answered + answers
            absorbedIdsByAssistantIndex[index] = [userId]
            absorbedUserIndices.insert(next)
        }
        return LinkedDecisionAnswers(
            absorbedUserIndices: absorbedUserIndices,
            answersByAssistantIndex: answersByAssistantIndex,
            absorbedIdsByAssistantIndex: absorbedIdsByAssistantIndex
        )
    }

    static func formatCopyableAnswers(_ answers: [AnsweredItem]) -> String {
        let sep = L10n.currentLanguage == .en ? ": " : "："
        return answers.map { "\($0.header ?? $0.question)\(sep)\($0.answer)" }.joined(separator: "\n")
    }

    /// True when the head of `sending` is an in-flight pure decision card submission that should stay attached even
    /// after the next assistant turn starts streaming.
    static func hasInFlightDecisionAnswer(_ sending: [SendingMessage], atLatest: Bool, isCompacting: Bool) -> Bool {
        guard atLatest, !isCompacting, let first = sending.first?.item,
            case .user(_, _, let files, let answers, let sender, _, _) = first,
            !answers.isEmpty, files.isEmpty, sender == nil
        else { return false }
        return true
    }

    /// Pending `ask_user`-only turns (no text/steps/errors and not yet answered) are already shown by the capsule bar
    /// above the composer, so omit a 0-height stub row until an answer attaches.
    static func isHiddenPendingAskTurn(_ item: DisplayItem, hasMergedAnswers: Bool) -> Bool {
        guard !hasMergedAnswers,
            case .assistant(_, let segments, let toolImages, let stop, _, _, _, _, let asks) = item
        else { return false }
        return segments.isEmpty && toolImages.isEmpty && stop == nil && asks.asked
    }
}

extension ChatRowLayoutEngine.Builder {
    /// Quiet inline receipt card merged into the asking assistant turn once the person submits an `ask_user` card.
    mutating func decisionReceipt(_ answers: [AnsweredItem], hasContentAbove: Bool, alignTrailing: Bool = false) {
        guard !answers.isEmpty else { return }
        if hasContentAbove { y += 8 }
        let maxW = contentRight - contentLeft
        let copyText = ChatRow.formatCopyableAnswers(answers)
        let allSkipped = answers.allSatisfy(\.isSkipped)
        if allSkipped {
            let first = answers[0]
            let label =
                answers.count == 1
                ? L10n.t("decision.skippedOne", first.header ?? first.question)
                : L10n.t("decision.skippedCount", answers.count)
            let font = palette.typography.footnote
            let textMax = max(60, maxW - 36)
            let layout = ChatTextLayout(
                ChatMarkdown.label(label, font: font, color: palette.secondaryLabel), maxWidth: textMax)
            let pillW = min(maxW, ceil(layout.size.width) + 34)
            let pillH = max(30, ceil(layout.size.height) + 12)
            let pillX = alignTrailing ? contentRight - pillW : contentLeft
            let pill = CGRect(x: pillX, y: y, width: pillW, height: pillH)
            let textY = pill.minY + (pillH - layout.size.height) / 2
            let iconY = pill.minY + 6 + max(0, (font.lineHeight - 13) / 2)
            nodes.append(
                .fill(
                    pill, color: ChatPalette.assistantBubbleFill, radius: 10, stroke: ChatPalette.assistantBubbleStroke)
            )
            nodes.append(
                .symbol(
                    CGRect(x: pill.minX + 10, y: iconY, width: 13, height: 13), name: "questionmark.circle", size: 12,
                    weight: .regular, color: .secondaryLabel))
            nodes.append(
                .text(CGRect(x: pill.minX + 27, y: textY, width: layout.size.width, height: layout.size.height), layout)
            )
            regions.append(.init(rect: pill, title: label, text: copyText))
            y = pill.maxY
            return
        }

        let padH: CGFloat = 11
        let padV: CGFloat = 8
        let innerMax = max(120, maxW - padH * 2)
        let topicFont = palette.typography.footnote
        let valueFont = palette.typography.secondaryMedium
        let skippedFont = palette.typography.footnote

        var headerLayout: ChatTextLayout?
        if answers.count > 1 {
            let heading = L10n.t("decision.confirmedCount", answers.count)
            headerLayout = ChatTextLayout(
                ChatMarkdown.label(heading, font: palette.typography.caption, color: palette.secondaryLabel),
                maxWidth: max(60, innerMax - 18))
        }

        enum RowLayout {
            case inline(
                topic: ChatTextLayout, value: ChatTextLayout, topicTopOffset: CGFloat, valueTopOffset: CGFloat,
                height: CGFloat)
            case stacked(topic: ChatTextLayout, value: ChatTextLayout, height: CGFloat)
        }

        var rowLayouts: [RowLayout] = []
        var contentWidth: CGFloat = headerLayout.map { $0.size.width + 18 } ?? 0
        var contentHeight: CGFloat = headerLayout.map { $0.size.height + 7 } ?? 0

        for (idx, answer) in answers.enumerated() {
            let topicText = answer.header ?? answer.question
            let valFont = answer.isSkipped ? skippedFont : valueFont
            let valColor = answer.isSkipped ? palette.secondaryLabel : palette.label
            let singleLineCandidate = !topicText.contains("\n") && !answer.answer.contains("\n")
            let topicW = singleLineCandidate ? Self.measureWidth(topicText, font: topicFont) : innerMax + 1
            let valW = singleLineCandidate ? Self.measureWidth(answer.answer, font: valFont) : innerMax + 1
            let colGap: CGFloat = 14
            if singleLineCandidate && topicW + colGap + valW <= innerMax {
                let topic = ChatTextLayout(
                    ChatMarkdown.label(topicText, font: topicFont, color: palette.secondaryLabel),
                    maxWidth: ceil(topicW) + 2)
                let value = ChatTextLayout(
                    ChatMarkdown.label(answer.answer, font: valFont, color: valColor), maxWidth: ceil(valW) + 2)
                let baselineDelta = valFont.ascender - topicFont.ascender
                let topicOffset = max(0, baselineDelta)
                let valueOffset = max(0, -baselineDelta)
                let h = max(topicOffset + topic.size.height, valueOffset + value.size.height)
                let needed = topic.size.width + colGap + value.size.width
                rowLayouts.append(
                    .inline(
                        topic: topic, value: value, topicTopOffset: topicOffset, valueTopOffset: valueOffset, height: h)
                )
                contentWidth = max(contentWidth, needed)
                contentHeight += (idx > 0 ? 6 : 0) + h
            } else {
                let topic = ChatTextLayout(
                    ChatMarkdown.label(topicText, font: topicFont, color: palette.secondaryLabel), maxWidth: innerMax)
                let value = ChatTextLayout(
                    ChatMarkdown.label(answer.answer, font: valFont, color: valColor), maxWidth: innerMax)
                let h = topic.size.height + 2 + value.size.height
                let needed = max(topic.size.width, value.size.width)
                rowLayouts.append(.stacked(topic: topic, value: value, height: h))
                contentWidth = max(contentWidth, needed)
                contentHeight += (idx > 0 ? 7 : 0) + h
            }
        }

        let minCardW: CGFloat = answers.count > 1 ? 220 : 0
        let cardW = min(maxW, max(minCardW, ceil(contentWidth) + padH * 2))
        let cardH = ceil(contentHeight) + padV * 2
        let cardX = alignTrailing ? contentRight - cardW : contentLeft
        let card = CGRect(x: cardX, y: y, width: cardW, height: cardH)
        nodes.append(
            .fill(card, color: ChatPalette.assistantBubbleFill, radius: 12, stroke: ChatPalette.assistantBubbleStroke))

        var cy = card.minY + padV
        if let headerLayout {
            nodes.append(
                .symbol(
                    CGRect(
                        x: card.minX + padH, y: cy + max(0, (palette.typography.caption.lineHeight - 12) / 2),
                        width: 12, height: 12), name: "questionmark.circle", size: 11, weight: .regular,
                    color: .secondaryLabel))
            nodes.append(
                .text(
                    CGRect(
                        x: card.minX + padH + 17, y: cy, width: headerLayout.size.width,
                        height: headerLayout.size.height), headerLayout))
            cy += headerLayout.size.height + 7
        }

        for (idx, row) in rowLayouts.enumerated() {
            switch row {
            case .inline(let topic, let value, let topicOffset, let valueOffset, let h):
                if idx > 0 { cy += 6 }
                nodes.append(
                    .text(
                        CGRect(
                            x: card.minX + padH, y: cy + topicOffset, width: topic.size.width, height: topic.size.height
                        ), topic))
                nodes.append(
                    .text(
                        CGRect(
                            x: card.maxX - padH - value.size.width, y: cy + valueOffset, width: value.size.width,
                            height: value.size.height), value))
                cy += h
            case .stacked(let topic, let value, let h):
                if idx > 0 { cy += 7 }
                nodes.append(
                    .text(CGRect(x: card.minX + padH, y: cy, width: topic.size.width, height: topic.size.height), topic)
                )
                nodes.append(
                    .text(
                        CGRect(
                            x: card.minX + padH, y: cy + topic.size.height + 2, width: value.size.width,
                            height: value.size.height), value))
                cy += h
            }
        }
        let regionTitle =
            answers.count == 1
            ? (answers[0].header ?? answers[0].question) : L10n.t("decision.confirmedCount", answers.count)
        regions.append(.init(rect: card, title: regionTitle, text: copyText))
        y = card.maxY
    }
}
