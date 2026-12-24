import SwiftUI

/// The 6 digits as tiles, three and three, as the computer shows them (apps/desktop/src/components/ui/CodeField.tsx). One
/// real field lies over the tiles that draw it: the number pad, paste and VoiceOver work as in any field.
struct PairingCodeField: View {
    let digits: String
    let wrong: Bool
    let focused: Bool
    /// Being tried: it keeps the keyboard, so that a refused code can be typed anew at once.
    let locked: Bool
    /// What the field holds after a change, whatever it is; gives back the digits it is to hold.
    let onText: (String) -> String
    @State private var text = ""
    @State private var selection: TextSelection?
    @ScaledMetric(relativeTo: .title2) private var tileHeight: CGFloat = 48

    var body: some View {
        HStack(spacing: 6) {
            ForEach(0..<PairingCodeText.digitCount, id: \.self) { place in
                tile(place)
                    .padding(.leading, place == PairingCodeText.digitCount / 2 ? 8 : 0)
            }
        }
        .environment(\.layoutDirection, .leftToRight)
        .accessibilityHidden(true)
        .overlay {
            TextField("", text: $text, selection: $selection)
                .keyboardType(.numberPad)
                .foregroundStyle(.clear)
                .tint(.clear)
                .frame(maxHeight: .infinity)
                .contentShape(Rectangle())
                .accessibilityLabel(L10n.t("pairing.code"))
                .accessibilityValue(PairingCodeText.spaced(digits))
                // Written and deleted at its end only, where the tile in ink is.
                .onChange(of: selection) { toEnd() }
                // What is refused goes from the field too: it is not seen there, and would be in the way of a Backspace.
                .onChange(of: text) { if text != digits { hold(onText(text)) } }
                .onChange(of: digits, initial: true) { hold(digits) }
        }
    }

    private func toEnd() {
        guard case .selection(let range) = selection?.indices, range != text.endIndex..<text.endIndex else { return }
        selection = TextSelection(insertionPoint: text.endIndex)
    }

    private func hold(_ digits: String) {
        guard text != digits else { return }
        text = digits
        // An index of the longer text before would lie past the end of this one.
        selection = TextSelection(insertionPoint: digits.endIndex)
    }

    private func tile(_ place: Int) -> some View {
        let digit = Array(digits).indices.contains(place) ? String(Array(digits)[place]) : ""
        let next = focused && !locked && place == digits.count
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        return Text(digit)
            .font(GookoFont.code)
            .foregroundStyle(locked ? .secondary : .primary)
            .lineLimit(1)
            .minimumScaleFactor(0.5)
            .frame(maxWidth: .infinity)
            .frame(height: tileHeight)
            .background(Color(uiColor: .secondarySystemGroupedBackground), in: shape)
            .overlay {
                shape.strokeBorder(
                    next ? Color.primary : wrong ? Color(uiColor: Palette.warn) : Color(uiColor: .separator),
                    lineWidth: next ? 1.5 : 1)
            }
    }
}
