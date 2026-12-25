import UIKit

// Mirrors Desktop `RunResultCards.tsx` on iOS:
// - A run that ended sits as a quiet, borderless single line (`title · snippet  HH:MM ›`), the pictures its report shows
//   small under it, that expands into a 2pt left-rail Markdown quote with a link to open the original session.
// - One awaiting a decision (`asking` / `questions`) stands open as a 2pt left-rail card.
// Which one a card is, and a closed one's line, are the server's (src/run-card-view.ts).

extension ChatRowLayoutEngine.Builder {
    mutating func runResultCards(
        rowId: String, cards: [RunResultCardItem], rest: RunResultCardsRest?, answered: Bool = false
    ) {
        for (index, card) in cards.enumerated() {
            if index > 0 { y += 8 }
            let key = "card:\(rowId):\(index)"
            if card.isExpanded {
                expandedRunCard(card: card)
            } else {
                compactRunCard(key: key, card: card, answered: answered)
            }
        }
        if let rest, !rest.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            y += 10
            quietLine(key: "notice:\(rowId):rest", label: rest.label, body: rest.body, copyTitle: rest.label)
        }
    }

    private mutating func compactRunCard(key: String, card: RunResultCardItem, answered: Bool) {
        let trimmedReply = card.reply.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasDetail = !trimmedReply.isEmpty
        let open = hasDetail && isOpen(key)
        let liveTitle = context.names.session[card.conversationId] ?? card.title
        let opens = !card.conversationId.isEmpty
        let font = palette.typography.footnoteMedium
        let lineH = ceil(font.lineHeight)
        let height = max(24, lineH + 4)

        var x = contentLeft
        if card.state != .done {
            nodes.append(
                .fill(CGRect(x: x, y: y + (height - 6) / 2, width: 6, height: 6), color: .tertiaryLabel, radius: 3))
            x += 12
        }

        // Measure fixed trailing elements (time, chevron, optional non-done state) before title so they never clip.
        let timeStr = card.formattedClock
        let timeW = Self.measureWidth(timeStr, font: palette.typography.caption)
        let chevronW: CGFloat = hasDetail ? 14 : 0
        let rightBound = contentRight - timeW - chevronW - 8

        let stateWord = Self.stateLabel(card.state)
        let stateW: CGFloat = stateWord.map { Self.measureWidth($0, font: palette.typography.footnote) } ?? 0
        let stateReserve: CGFloat = stateW > 0 ? stateW + 6 : 0

        let snippet = card.preview
        let showSnippet = !snippet.isEmpty && !open && !answered
        let availForTitle = max(1, rightBound - x - stateReserve)
        let titleMaxW = showSnippet ? min(availForTitle, max(44, availForTitle * 0.42)) : availForTitle
        let titleNode = labelNode(
            CGRect(x: x, y: y, width: titleMaxW, height: height), liveTitle, .footnotePrimary)
        nodes.append(titleNode)
        if case .text(let frame, _) = titleNode {
            x = frame.maxX
        } else {
            x += min(titleMaxW, Self.measureWidth(liveTitle, font: palette.typography.footnote))
        }

        if let stateWord, stateW > 0 {
            x += 6
            let stateBoxW = max(1, min(stateW, rightBound - x))
            nodes.append(
                labelNode(
                    CGRect(x: x, y: y, width: stateBoxW, height: height), stateWord,
                    card.state == .error ? .footnotePrimary : .footnoteSecondary))
            x += stateBoxW
        }

        if showSnippet {
            let sep = " · "
            let sepW = Self.measureWidth(sep, font: palette.typography.footnote)
            if rightBound - x > sepW + 24 {
                nodes.append(labelNode(CGRect(x: x, y: y, width: sepW, height: height), sep, .footnoteTertiary))
                x += sepW
                let snipW = max(1, rightBound - x)
                nodes.append(labelNode(CGRect(x: x, y: y, width: snipW, height: height), snippet, .footnoteSecondary))
            }
        }

        let timeX = contentRight - chevronW - timeW
        nodes.append(
            labelNode(CGRect(x: timeX, y: y, width: timeW, height: height), timeStr, .captionSecondary))
        if hasDetail {
            let chevronName = open ? "chevron.down" : "chevron.right"
            nodes.append(
                .symbol(
                    CGRect(x: contentRight - 11, y: y + (height - 11) / 2, width: 11, height: 11),
                    name: chevronName, size: 9.5, weight: .medium, color: .tertiaryLabel))
            // Keep tap rects strictly inside this card's vertical band so stacked cards never steal each other's taps.
            let padV: CGFloat = open ? 2 : 3
            let tapTop = max(0, y - padV)
            let tapHeight = height + padV * 2
            nodes.append(
                .tap(
                    CGRect(x: contentLeft, y: tapTop, width: contentRight - contentLeft, height: tapHeight),
                    .toggle(key)))
        }
        y += height

        if !open {
            var seen: Set<String> = []
            let pictures = card.embeddedFileIds.compactMap { id -> ChatImageNode? in
                guard seen.insert(id).inserted, let file = card.files[id], file.isRenderableInlineImage || file.isVideo
                else { return nil }
                return makeMarkdownImageNode(
                    alt: file.name, source: "gooko://files/\(id)", files: card.files, streaming: false,
                    imageMaxPixelSize: 480, fill: true)
            }
            if !pictures.isEmpty {
                let side: CGFloat = 72
                y += 6
                nodes.append(
                    .imageStrip(
                        CGRect(x: contentLeft, y: y, width: contentRight - contentLeft, height: side), pictures,
                        side: side))
                y += side + 8
            }
            return
        }
        let bodyX = contentLeft + 14
        let bodyWidth = contentRight - bodyX
        let top = y + 6
        var mdStyle = style(text: palette.label)
        mdStyle.files = card.files
        let bottom = appendMarkdownBlocks(
            ChatMarkdown.blocks(card.reply, style: mdStyle),
            at: CGPoint(x: bodyX, y: top), width: bodyWidth, spacing: 8, rulePad: 4, files: card.files,
            imageMaxPixelSize: 960, imageMaxSize: CGSize(width: min(bodyWidth, 240), height: 240),
            imageFallbackSize: CGSize(width: min(bodyWidth, 200), height: 150),
            showUnknownImageFallback: true, into: &nodes
        )
        var endY = bottom
        if card.cut {
            endY += 4
            let cutH = ceil(palette.typography.caption.lineHeight)
            nodes.append(
                labelNode(
                    CGRect(x: bodyX, y: endY, width: bodyWidth, height: cutH),
                    L10n.t("chat.result.cut"), .captionSecondary))
            endY += cutH
        }
        if opens {
            endY += 10
            let openTitle = L10n.t("chat.result.openSession")
            let openW = Self.measureWidth(openTitle, font: palette.typography.footnoteMedium)
            let linkH = max(24, ceil(palette.typography.footnoteMedium.lineHeight) + 4)
            let labelW = min(bodyWidth - 16, openW)
            nodes.append(
                labelNode(
                    CGRect(x: bodyX, y: endY, width: labelW, height: linkH),
                    openTitle, .footnoteMediumSecondary))
            nodes.append(
                .symbol(
                    CGRect(x: bodyX + labelW + 4, y: endY + (linkH - 11) / 2, width: 11, height: 11),
                    name: "arrow.up.right", size: 9.5, weight: .medium, color: .tertiaryLabel))
            nodes.append(
                .tap(
                    CGRect(x: bodyX, y: endY - 4, width: min(bodyWidth, labelW + 24), height: linkH + 8),
                    .openConversation(card.conversationId)))
            endY += linkH + 4
        }
        nodes.append(
            .fill(
                CGRect(x: contentLeft, y: top, width: 2, height: max(4, endY - top)), color: UIColor.separator,
                radius: 1))
        regions.append(
            .init(
                rect: CGRect(x: bodyX, y: top, width: bodyWidth, height: max(4, bottom - top)),
                title: liveTitle, text: GookoURI.humanize(card.reply, files: card.files)))
        y = endY + 4
    }

    private mutating func expandedRunCard(card: RunResultCardItem) {
        let top = y
        let bodyX = contentLeft + 14
        let bodyWidth = contentRight - bodyX
        let liveTitle = context.names.session[card.conversationId] ?? card.title
        let opens = !card.conversationId.isEmpty
        let headH = max(22, ceil(palette.typography.footnoteMedium.lineHeight) + 4)

        // Lay out trailing time + state + optional open icon first so a long title truncates without hiding metadata.
        let timeStr = card.formattedClock
        let timeW = Self.measureWidth(timeStr, font: palette.typography.caption)
        let arrowW: CGFloat = opens ? 16 : 0
        let stateWord = Self.stateLabel(card.state)
        let stateW = stateWord.map { Self.measureWidth($0, font: palette.typography.footnote) + 8 } ?? 0
        let metaReserve = stateW + timeW + arrowW + 8
        let titleW = max(44, bodyWidth - metaReserve)

        let titleNode = labelNode(CGRect(x: bodyX, y: y, width: titleW, height: headH), liveTitle, .footnotePrimary)
        nodes.append(titleNode)

        var rx = contentRight
        if opens {
            rx -= 12
            nodes.append(
                .symbol(
                    CGRect(x: rx, y: y + (headH - 11) / 2, width: 12, height: 12),
                    name: "arrow.up.right", size: 10, weight: .medium, color: .tertiaryLabel))
            rx -= 6
        }
        rx -= timeW
        nodes.append(labelNode(CGRect(x: rx, y: y, width: timeW, height: headH), timeStr, .captionSecondary))
        rx -= stateW
        if card.state == .error || card.state == .asking {
            let dotColor: UIColor = card.state == .error ? .tertiaryLabel : Palette.dotWait
            nodes.append(
                .fill(CGRect(x: rx - 10, y: y + (headH - 6) / 2, width: 6, height: 6), color: dotColor, radius: 3))
        }
        if let stateWord {
            nodes.append(
                labelNode(
                    CGRect(x: rx, y: y, width: stateW - 8, height: headH), stateWord,
                    card.state == .error ? .footnotePrimary : .footnoteSecondary))
        }

        if opens {
            // Strictly bounded to the header row so it never intercepts links on line 1 of `card.reply`.
            nodes.append(
                .tap(
                    CGRect(x: bodyX, y: y, width: bodyWidth, height: headH + 4),
                    .openConversation(card.conversationId)))
        }
        y += headH + 8

        if !card.reply.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let replyStart = y
            var mdStyle = style(text: palette.label)
            mdStyle.files = card.files
            y = appendMarkdownBlocks(
                ChatMarkdown.blocks(card.reply, style: mdStyle),
                at: CGPoint(x: bodyX, y: y), width: bodyWidth, spacing: 8, rulePad: 4, files: card.files,
                imageMaxPixelSize: 1200, imageMaxSize: CGSize(width: bodyWidth, height: 280),
                imageFallbackSize: CGSize(width: min(bodyWidth, 240), height: 180),
                showUnknownImageFallback: true, into: &nodes
            )
            regions.append(
                .init(
                    rect: CGRect(x: bodyX, y: replyStart, width: bodyWidth, height: max(4, y - replyStart)),
                    title: liveTitle, text: GookoURI.humanize(card.reply, files: card.files)))
            if card.cut {
                y += 4
                let cutH = ceil(palette.typography.caption.lineHeight)
                nodes.append(
                    labelNode(
                        CGRect(x: bodyX, y: y, width: bodyWidth, height: cutH),
                        L10n.t("chat.result.cut"), .captionSecondary))
                y += cutH
            }
        }

        if !card.questions.isEmpty {
            y += 6
            let listText = card.questions.map { "- \($0)" }.joined(separator: "\n")
            y = appendMarkdownBlocks(
                ChatMarkdown.blocks(listText, style: style(text: palette.label)),
                at: CGPoint(x: bodyX, y: y), width: bodyWidth, spacing: 4, rulePad: 2, files: [:],
                imageMaxPixelSize: 960, imageMaxSize: CGSize(width: bodyWidth, height: 160),
                imageFallbackSize: CGSize(width: 160, height: 120),
                showUnknownImageFallback: false, into: &nodes
            )
        }

        let galleryFiles = card.galleryFiles
        if !galleryFiles.isEmpty {
            let toolImgs = galleryFiles.map { file in
                AssistantToolImage(id: file.id, name: file.name, file: file, source: "path", callId: nil)
            }
            let imgH = toolImageNodes(toolImgs, at: CGPoint(x: bodyX, y: y + 6), width: bodyWidth, into: &nodes)
            if imgH > 0 { y += 6 + imgH }
        }

        nodes.append(
            .fill(
                CGRect(x: contentLeft, y: top, width: 2, height: max(4, y - top)), color: UIColor.separator, radius: 1))
    }

    /// One that is done says nothing of it.
    private static func stateLabel(_ state: RunResultCardItem.State) -> String? {
        switch state {
        case .done: nil
        case .asking: L10n.t("chat.result.asking")
        case .error: L10n.t("chat.result.error")
        case .stopped: L10n.t("chat.result.stopped")
        }
    }
}
