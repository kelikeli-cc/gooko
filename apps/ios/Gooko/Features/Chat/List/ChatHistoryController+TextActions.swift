import UIKit

/// Where a row was pressed for its menu, and what "Select text" would select there.
struct ChatPress {
    let point: CGPoint
    /// The part of the row under the finger with its own text (thinking, tool output): the menu is about it alone. Nil
    /// for the message itself.
    var region: ChatRowLayout.Region?
    /// The paragraph, list item, code block or cell under the finger, or the nearest one; nil when the text is not drawn
    /// whole (a tool's output, a card).
    var target: ChatTextSelection.Target?
}

extension ChatHistoryController {
    func scrolledSideways(_ row: ChatRowView) { textSelection.scrolledSideways(row) }

    func press(at point: CGPoint, of row: ChatRow, _ layout: ChatRowLayout, in view: ChatRowView) -> ChatPress {
        let index = layout.regions.firstIndex { $0.rect.insetBy(dx: -4, dy: -4).contains(point) }
        var press = ChatPress(point: point)
        press.region = index.map { layout.regions[$0] }.flatMap { $0.text == row.copyableText ? nil : $0 }
        if let text = ChatSelectableText.all(in: layout).first(where: { $0.region == index }) {
            text.offsets = view.sidewaysOffsets
            press.target = text.block(at: point).map { .init(rowId: row.id, text: text, range: $0) }
        }
        return press
    }

    private func copyAction(_ title: String, symbol: String, _ text: @escaping @MainActor () -> String) -> UIAction {
        UIAction(title: title, image: UIImage(systemName: symbol)) { [weak self] _ in
            UIPasteboard.general.string = text()
            self?.notifyCopied()
        }
    }

    /// The menu of a pressed row: the link under the finger, then the message, or the part of it pressed.
    func rowMenu(_ row: ChatRow, link: URL?, press: ChatPress?) -> UIMenu {
        var children: [UIMenuElement] = []
        if let link { children.append(linkMenu(link, rowId: row.id)) }
        let drawn = press?.target?.text
        if let region = press?.region {
            let actions = textActions(
                region.text, copying: { drawn?.wholeText ?? region.text }, quoting: region.text, of: row, press?.target)
            children.append(
                UIMenu(
                    title: region.title, options: .displayInline, preferredElementSize: .medium, children: actions))
        } else if let text = row.copyableText {
            let actions = textActions(
                text, copying: { row.readableText ?? text }, quoting: row.quotableText ?? text, of: row, press?.target)
            children.append(UIMenu(options: .displayInline, preferredElementSize: .medium, children: actions))
            // Only where it would differ: a reply written in Markdown.
            if let markdown = row.markdownText, let drawn, drawn.wholeText != markdown {
                children.append(copyAction(L10n.t("chat.context.copyMarkdown"), symbol: "number") { markdown })
            }
        }
        let steps = row.stepsMenu(expanded: expanded) { [weak self] in self?.showSteps(of: row) }
        if let steps { children.append(steps) }
        return UIMenu(children: children)
    }

    /// - Parameters:
    ///   - text: as it was written: what the sheet shows, where it cannot be selected in place.
    ///   - copying: what "Copy" puts on the clipboard, made when it is chosen.
    ///   - quoting: that text as a quote of it reads.
    private func textActions(
        _ text: String, copying: @escaping @MainActor () -> String, quoting: String, of row: ChatRow,
        _ target: ChatTextSelection.Target?
    ) -> [UIAction] {
        let seq = viewModel.quotedSeq(itemId: row.id)
        var actions = [copyAction(L10n.t("common.copy"), symbol: "doc.on.doc", copying)]
        if let onQuote {
            actions.append(
                UIAction(title: L10n.t("chat.quote"), image: UIImage(systemName: "quote.closing")) { _ in
                    onQuote(MessageQuote(text: quoting, seq: seq))
                })
        }
        actions.append(
            UIAction(title: L10n.t("chat.selectText"), image: UIImage(systemName: "selection.pin.in.out")) {
                [weak self] _ in
                // VoiceOver cannot take hold of the handles over drawn text; the sheet's text view it can.
                if let target, !UIAccessibility.isVoiceOverRunning {
                    self?.textSelection.select(target)
                } else {
                    self?.onSelectText(ChatPresentedText(text: text, seq: seq))
                }
            })
        return actions
    }

    /// What a pressed row lifts under its menu: the picture or the part pressed, else the message.
    func targetedPreview(for indexPath: IndexPath) -> UITargetedPreview? {
        guard let cell = collectionView.cellForItem(at: indexPath) as? ChatRowCell else { return nil }
        let press = contextMenuPreview?.indexPath == indexPath ? contextMenuPreview?.press : nil
        let local = press?.point ?? CGPoint(x: cell.rowView.bounds.midX, y: cell.rowView.bounds.midY)
        let screen = cell.rowView.convert(collectionView.bounds, from: collectionView)
        if cell.rowView.imageNode(at: local) == nil, displayed[cell.rowView.currentRowId]?.file(at: local) == nil,
            let region = press?.region, let preview = cell.rowView.preview(of: region, on: screen)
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
    /// A picture of one part of the row; the rest stays where it is. Nil when it is not on screen.
    func preview(of region: ChatRowLayout.Region, on screen: CGRect) -> UITargetedPreview? {
        let shown = region.rect.insetBy(dx: -10, dy: -6).intersection(screen)
        guard !shown.isEmpty,
            let picture = resizableSnapshotView(from: shown, afterScreenUpdates: false, withCapInsets: .zero)
        else { return nil }
        let parameters = UIPreviewParameters()
        // A step above the dimmed page in the dark, where a shadow does not show.
        let dark = traitCollection.userInterfaceStyle == .dark
        parameters.backgroundColor = dark ? ChatPalette.assistantBubbleFill : ChatPalette.canvasBackground
        parameters.visiblePath = UIBezierPath(roundedRect: picture.bounds, cornerRadius: 12)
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
