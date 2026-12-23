import SwiftUI

extension AlertTone {
    /// For what is drawn: dots, icons, tinted backgrounds.
    var color: Color {
        switch self {
        case .new: .blue
        case .waiting: .orange
        case .failed: .red
        }
    }

    /// For words: the system orange is too light to read on white, so there it is a deeper one.
    var ink: Color {
        switch self {
        case .new, .failed: color
        case .waiting:
            Color(
                uiColor: UIColor { traits in
                    traits.userInterfaceStyle == .dark
                        ? .systemOrange : UIColor(red: 0.64, green: 0.34, blue: 0, alpha: 1)
                })
        }
    }
}

/// The dot before a title or beside one. `label` says it to VoiceOver, where no words around it do.
struct AlertDot: View {
    nonisolated static let size: CGFloat = 7
    /// On a picture or a button.
    nonisolated static let cornerSize: CGFloat = 9

    let tone: AlertTone
    var size = AlertDot.size
    var label: String? = nil

    var body: some View {
        Circle()
            .fill(tone.color)
            .frame(width: size, height: size)
            .accessibilityLabel(label ?? "")
            .accessibilityHidden(label == nil)
    }
}

extension View {
    /// A dot on the edge of a round picture, top right. The picture is cut away around it, so the dot stands clear on any
    /// background (a pressed row, glass) without knowing its color.
    func alertDot(_ tone: AlertTone?, diameter: CGFloat, label: String? = nil) -> some View {
        // From the corner of the picture's frame to the point of the circle nearest to it.
        let inset = diameter / 2 * (1 - CGFloat(0.5).squareRoot())
        let half = AlertDot.cornerSize / 2
        return
            clipShape(DotCutout(inset: inset, radius: tone == nil ? 0 : half + 2), style: FillStyle(eoFill: true))
            .overlay(alignment: .topTrailing) {
                if let tone {
                    AlertDot(tone: tone, size: AlertDot.cornerSize, label: label)
                        .offset(x: half - inset, y: inset - half)
                }
            }
    }
}

/// Everything but a hole around the dot (even-odd).
private struct DotCutout: Shape {
    let inset: CGFloat
    let radius: CGFloat

    func path(in rect: CGRect) -> Path {
        var path = Path(rect)
        if radius > 0 {
            path.addEllipse(
                in: CGRect(
                    x: rect.maxX - inset - radius, y: rect.minY + inset - radius, width: radius * 2,
                    height: radius * 2))
        }
        return path
    }
}
