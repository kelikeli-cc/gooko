import UIKit

/// Where a row was pressed for its menu, and what "Select text" would select there.
struct ChatPress {
    let point: CGPoint
    /// The part of the row under the finger with its own text (thinking, tool output, a notice).
    var region: ChatRowLayout.Region?
    /// Text drawn in that part; nil when it is not drawn whole (a tool's output, a card).
    var inRegion: ChatTextSelection.Target?
    /// The paragraph, list item, code block or cell of the message itself under the finger, or the nearest one.
    var inMessage: ChatTextSelection.Target?

    /// The words the menu is about, lifted out of the row while it is open.
    var target: ChatTextSelection.Target? { region == nil ? inMessage : inRegion }
}

extension ChatHistoryController {
    func scrolledSideways(_ row: ChatRowView) { textSelection.scrolledSideways(row) }

    func press(at point: CGPoint, of row: ChatRow, _ layout: ChatRowLayout, in view: ChatRowView) -> ChatPress {
        var press = ChatPress(point: point)
        let index = layout.regions.firstIndex { $0.rect.insetBy(dx: -4, dy: -4).contains(point) }
        press.region = index.map { layout.regions[$0] }
        let texts = ChatSelectableText.all(in: layout)
        let offsets = view.sidewaysOffsets
        func target(_ region: Int?) -> ChatTextSelection.Target? {
            guard let text = texts.first(where: { $0.region == region }) else { return nil }
            text.offsets = offsets
            return text.block(at: point).map { ChatTextSelection.Target(rowId: row.id, text: text, range: $0) }
        }
        if let index { press.inRegion = target(index) }
        press.inMessage = target(nil)
        return press
    }

    private func copyAction(_ title: String, symbol: String, _ text: @escaping @MainActor () -> String) -> UIAction {
        UIAction(title: title, image: UIImage(systemName: symbol)) { [weak self] _ in
            UIPasteboard.general.string = text()
            self?.notifyCopied()
        }
    }

    /// The menu of a pressed row: the link under the finger; the words the menu lifts, side by side; the whole message.
    func rowMenu(_ row: ChatRow, link: URL?, press: ChatPress?) -> UIMenu {
        var children: [UIMenuElement] = []
        if let link { children.append(linkMenu(link, rowId: row.id)) }
        let whole = row.copyableText
        let lifted = press?.target.map { $0.text.text(in: $0.range) } ?? press?.region?.text
        // All there is to copy: "Copy all" would say it again.
        let isWhole = lifted == nil || press?.target?.isWhole ?? true && press?.region.map { $0.text == whole } ?? true
        let copied: @MainActor () -> String = { (isWhole ? row.readableText : nil) ?? lifted ?? whole ?? "" }
        if let written = press?.region?.text ?? whole {
            let quoted = lifted ?? row.quotableText ?? written
            let actions = passageActions(of: row, written: written, copied: copied, quoted: quoted, press?.target)
            children.append(
                UIMenu(
                    title: press?.region?.title ?? "", options: .displayInline, preferredElementSize: .medium,
                    children: actions))
        }
        if let whole {
            var actions: [UIAction] = []
            if !isWhole {
                actions.append(
                    copyAction(L10n.t("chat.context.copyAll"), symbol: "doc.on.doc") { row.readableText ?? whole })
            }
            // Only where it would differ: a reply written in Markdown.
            if let markdown = row.markdownText, let text = press?.inMessage?.text, text.wholeText != markdown {
                actions.append(copyAction(L10n.t("chat.context.copyMarkdown"), symbol: "number") { markdown })
            }
            actions.append(
                UIAction(title: L10n.t("tasks.new"), image: UIImage(systemName: "square.and.pencil")) {
                    [weak self] _ in self?.onSaveAsTask(whole)
                })
            children.append(UIMenu(options: .displayInline, children: actions))
        }
        let steps = row.stepsMenu(expanded: expanded) { [weak self] in self?.showSteps(of: row) }
        if let steps { children.append(steps) }
        return UIMenu(children: children)
    }

    /// - Parameter written: what the sheet shows, where the text cannot be selected in place.
    private func passageActions(
        of row: ChatRow, written: String, copied: @escaping @MainActor () -> String, quoted: String,
        _ target: ChatTextSelection.Target?
    ) -> [UIAction] {
        let seq = viewModel.quotedSeq(itemId: row.id)
        var actions = [copyAction(L10n.t("common.copy"), symbol: "doc.on.doc", copied)]
        if let onQuote {
            actions.append(
                UIAction(title: L10n.t("chat.quote"), image: UIImage(systemName: "quote.closing")) { _ in
                    onQuote(MessageQuote(text: quoted, seq: seq))
                })
        }
        actions.append(
            UIAction(title: L10n.t("chat.selectText"), image: UIImage(systemName: "selection.pin.in.out")) {
                [weak self] _ in
                // VoiceOver cannot take hold of the handles over drawn text; the sheet's text view it can.
                if let target, !UIAccessibility.isVoiceOverRunning {
                    self?.textSelection.select(target)
                } else {
                    self?.onSelectText(ChatPresentedText(text: written, seq: seq))
                }
            })
        return actions
    }

    /// What a pressed row lifts under its menu: the picture or the words pressed, else the row.
    func targetedPreview(for indexPath: IndexPath) -> UITargetedPreview? {
        guard let cell = collectionView.cellForItem(at: indexPath) as? ChatRowCell else { return nil }
        let press = contextMenuPreview?.indexPath == indexPath ? contextMenuPreview?.press : nil
        let local = press?.point ?? CGPoint(x: cell.rowView.bounds.midX, y: cell.rowView.bounds.midY)
        let screen = cell.rowView.convert(collectionView.bounds, from: collectionView)
        if cell.rowView.imageNode(at: local) == nil, displayed[cell.rowView.currentRowId]?.file(at: local) == nil,
            let press, let preview = cell.rowView.preview(of: press, on: screen)
        {
            return preview
        }
        return cell.rowView.contextMenuTargetedPreview(at: local)
    }

    /// The row an earlier row became: the streaming draft becomes the stored message in the same place (the last row,
    /// if it is an answer; a draft cleared without one has none).
    func successor(of id: String) -> String? {
        guard id == "live-draft", !rows.contains(where: { $0.id == id }) else { return id }
        guard let last = rows.last, case .assistant = last.kind else { return nil }
        return last.id
    }

    /// After collapsing a long message from its end: if its top is above the screen, bring it back to the top edge.
    func revealTop(of id: String) {
        guard let index = rows.firstIndex(where: { $0.id == id }), let frame = listLayout.frame(at: index) else {
            return
        }
        let visibleTop = collectionView.contentOffset.y + collectionView.contentInset.top
        guard frame.minY < visibleTop else { return }
        let target = frame.minY - collectionView.contentInset.top - 8
        collectionView.setContentOffset(CGPoint(x: 0, y: min(max(target, minOffsetY()), maxOffsetY())), animated: true)
    }

    func rowFrame(_ id: String) -> CGRect? {
        rows.firstIndex { $0.id == id }.flatMap { listLayout.frame(at: $0) }
    }
}

extension ChatRowView {
    /// What the menu lifts out of the row: a picture of the words "Select text" would select, or of the part pressed
    /// where they cannot be selected in place. The menu opens beside it and the rest of the message stays where it is.
    /// Nil when it is not on screen.
    func preview(of press: ChatPress, on screen: CGRect) -> UITargetedPreview? {
        let parameters = UIPreviewParameters()
        // A step above the dimmed page in the dark, where a shadow does not show.
        let dark = traitCollection.userInterfaceStyle == .dark
        parameters.backgroundColor = dark ? ChatPalette.assistantBubbleFill : ChatPalette.canvasBackground
        var shown = CGRect.null
        var radius: CGFloat = 12
        if let target = press.target {
            let words = target.text.frame(of: target.range)
            shown = target.text.codeBlock(of: target.range) ?? words.insetBy(dx: -10, dy: -6)
            if let bubble = bubbleFrame(around: words) {
                // The bubble is the ground; one of a single paragraph lifts whole.
                parameters.backgroundColor = .clear
                let whole = words.minY - 14 <= bubble.minY && words.maxY + 14 >= bubble.maxY
                shown =
                    whole ? bubble : CGRect(x: bubble.minX, y: shown.minY, width: bubble.width, height: shown.height)
                if whole { radius = ChatMetrics.bubbleRadius }
            }
        } else if let region = press.region {
            shown = region.rect
        }
        shown = shown.intersection(screen)
        guard !shown.isEmpty,
            let picture = resizableSnapshotView(from: shown, afterScreenUpdates: false, withCapInsets: .zero)
        else { return nil }
        parameters.visiblePath = UIBezierPath(roundedRect: picture.bounds, cornerRadius: radius)
        return UITargetedPreview(
            view: picture, parameters: parameters,
            target: UIPreviewTarget(container: self, center: CGPoint(x: shown.midX, y: shown.midY)))
    }
}

extension ChatRow {
    /// The whole message as it reads, for a quote: the owner's words as written, others without their Markdown.
    var quotableText: String? {
        if case .user = kind { return copyableText }
        return copyableText.map(MarkdownPlainText.lines)
    }
}
