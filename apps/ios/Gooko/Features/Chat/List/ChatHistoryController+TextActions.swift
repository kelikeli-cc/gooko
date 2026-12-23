import UIKit

extension ChatHistoryController {
    /// What a long press offers for some text of a row: the whole message, or one part of it.
    func textActions(_ text: String, of row: ChatRow, copyTitle: String) -> [UIAction] {
        let seq = viewModel.quotedSeq(itemId: row.id)
        var actions = [
            UIAction(title: copyTitle, image: UIImage(systemName: "doc.on.doc")) { [weak self] _ in
                UIPasteboard.general.string = text
                self?.notifyCopied()
            },
            UIAction(title: L10n.t("chat.selectText"), image: UIImage(systemName: "selection.pin.in.out")) {
                [weak self] _ in self?.onSelectText(ChatPresentedText(text: text, seq: seq))
            },
            UIAction(title: L10n.t("tasks.new"), image: UIImage(systemName: "square.and.pencil")) {
                [weak self] _ in self?.onSaveAsTask(text)
            },
        ]
        if let onQuote {
            let whole = text == row.copyableText
            actions.insert(
                UIAction(title: L10n.t("chat.quote"), image: UIImage(systemName: "arrow.turn.up.left")) { _ in
                    onQuote(MessageQuote(text: whole ? row.quotableText ?? text : text, seq: seq))
                }, at: 0)
        }
        return actions
    }
}

extension ChatRow {
    /// The whole message as it reads, for a quote: the owner's words as written, others without their Markdown.
    var quotableText: String? {
        if case .user = kind { return copyableText }
        return copyableText.map(MarkdownPlainText.lines)
    }
}
