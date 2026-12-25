import SwiftUI
import UIKit

/// Text of a message to select from, and where a quote of it goes back to.
struct ChatPresentedText: Identifiable {
    let id = UUID()
    let text: String
    var seq: Int? = nil
}

/// "选择文本" where the list cannot select in place (`ChatTextSelection`): text it draws only part of (a tool's output, a
/// card) and with VoiceOver, in a plain selectable text view. The menu over a selection also quotes it.
struct ChatTextSelectionSheet: View {
    let item: ChatPresentedText
    /// Called once the sheet has gone, so the composer can take the keyboard. Nil where nothing can be sent.
    var onQuote: ((MessageQuote) -> Void)?
    @State private var quoted: String?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            SelectableTextView(
                text: item.text,
                onQuote: onQuote == nil
                    ? nil
                    : {
                        quoted = $0
                        dismiss()
                    }
            )
            .navigationTitle(L10n.t("chat.selectText"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    ConfirmButton(title: L10n.t("common.done")) { dismiss() }
                }
            }
        }
        .onDisappear {
            if let quoted { onQuote?(MessageQuote(text: quoted, seq: item.seq)) }
        }
    }
}

private struct SelectableTextView: UIViewRepresentable {
    let text: String
    let onQuote: ((String) -> Void)?

    final class Coordinator: NSObject, UITextViewDelegate {
        var onQuote: ((String) -> Void)?

        func textView(
            _ textView: UITextView, editMenuForTextInRanges ranges: [NSValue], suggestedActions: [UIMenuElement]
        ) -> UIMenu? {
            let all = textView.text as NSString
            let selected = ranges.map { all.substring(with: $0.rangeValue) }.joined(separator: "\n")
            guard let onQuote, !selected.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
            let quote = UIAction(title: L10n.t("chat.quote"), image: UIImage(systemName: "quote.closing")) { _ in
                onQuote(selected)
            }
            return UIMenu(children: [quote] + suggestedActions)
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.font = UIFont.preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.textContainerInset = UIEdgeInsets(top: 16, left: 12, bottom: 24, right: 12)
        view.text = text
        view.delegate = context.coordinator
        context.coordinator.onQuote = onQuote
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.onQuote = onQuote
        if view.text != text { view.text = text }
    }
}
