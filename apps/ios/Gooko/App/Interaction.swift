import SwiftUI

/// A move or a scale that becomes a plain fade under Reduce Motion (docs/design-system.md §5).
private struct MotionTransition: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let transition: AnyTransition

    func body(content: Content) -> some View {
        content.transition(reduceMotion ? .opacity : transition)
    }
}

extension View {
    func motionTransition(_ transition: AnyTransition) -> some View {
        modifier(MotionTransition(transition: transition))
    }
}

/// `.plain` without losing the press: the label dims while a finger is on it, as a system button's does.
struct PressableButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.6 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

extension ButtonStyle where Self == PressableButtonStyle {
    static var pressable: PressableButtonStyle { PressableButtonStyle() }
}

/// Unified button metrics so hero CTAs, sheet action bars, and inline pills share one rhythm across screens.
enum GookoButton {
    /// Label min-height inside `.glassProminent` / `.glass` for full-screen hero CTAs.
    static let heroMinHeight: CGFloat = 36
    /// Label min-height inside `.glassProminent` / `.glass` for sheet bottom bars.
    static let sheetMinHeight: CGFloat = 32
    /// Min-height for compact inline capsule pills inside list rows and cards.
    static let pillMinHeight: CGFloat = 30
}

/// The button that confirms or closes, at the end of a sheet's toolbar: filled with ink. Its label is colored here, as the
/// system writes in white on a prominent button, and the ink of the dark theme is nearly white.
struct ConfirmButton: View {
    let title: String
    /// Drawn in place of the title, which VoiceOver still reads.
    var systemImage: String? = nil
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(action: action) {
            Group {
                if let systemImage {
                    Image(systemName: systemImage)
                } else {
                    Text(title)
                }
            }
            .fontWeight(.semibold)
            .foregroundStyle(Color(uiColor: ChatPalette.composerActionIcon).opacity(isEnabled ? 1 : 0.45))
        }
        .buttonStyle(.glassProminent)
        .tint(Color(uiColor: ChatPalette.composerActionFill))
        .accessibilityLabel(title)
    }
}

/// Unified section header style across all insetGrouped lists, forms, and home sections.
/// Uses concrete `.secondaryLabel` so SwiftUI's plain `Section` header doesn't double-dim hierarchical `.secondary`.
func gookoSectionHeader(_ title: String) -> some View {
    Text(title)
        .font(GookoFont.metaMedium)
        .foregroundStyle(Color(uiColor: .secondaryLabel))
        .textCase(nil)
}

/// Gooko's plain lists (Home, the task screen, a project, Search) share one rhythm: rows padded alike, faint hairlines
/// that start where the text does, and headers set the same distance above their rows.
enum GookoList {
    static let rowPadding: CGFloat = 11
    static let separator = Color(uiColor: .separator).opacity(0.45)
    static let headerInsets = EdgeInsets(top: 10, leading: 16, bottom: 4, trailing: 16)
}

extension View {
    /// A row of a plain list: `leading` is where its content starts, `separatorFrom` how far in from there its
    /// hairline does (where the text starts).
    func gookoListRow(leading: CGFloat = 16, separatorFrom: CGFloat = 0) -> some View {
        listRowInsets(
            EdgeInsets(top: GookoList.rowPadding, leading: leading, bottom: GookoList.rowPadding, trailing: 16)
        )
        .listRowSeparatorTint(GookoList.separator)
        .alignmentGuide(.listRowSeparatorLeading) { dimensions in dimensions[.leading] + separatorFrom }
    }
}

/// A plain list's section header, set at `GookoList.headerInsets`.
func gookoListHeader(_ title: String) -> some View {
    gookoSectionHeader(title).listRowInsets(GookoList.headerInsets)
}
