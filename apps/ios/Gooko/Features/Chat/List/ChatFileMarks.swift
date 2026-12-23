import CoreGraphics
import Foundation
import UIKit

/// The shapes of the file marks: `src/shared/file-icons.json`, which the desktop app draws too (`LinkBrandIcon.tsx`).
/// A page in the kind's color with a sign cut out of it, and a lighter folded corner.
struct ChatFileMarkShapes: Decodable, Sendable {
    let page: String
    let fold: String
    let marks: [String: String]

    static let shared: ChatFileMarkShapes = {
        guard let url = Bundle.main.url(forResource: "file-icons", withExtension: "json"),
            let data = try? Data(contentsOf: url),
            let shapes = try? JSONDecoder().decode(ChatFileMarkShapes.self, from: data)
        else {
            assertionFailure("file-icons.json is missing from the app or unreadable")
            return ChatFileMarkShapes(page: "", fold: "", marks: [:])
        }
        return shapes
    }()

    static let foldOpacity: CGFloat = 0.5

    /// The page with a kind's sign, to fill by the even-odd rule.
    func path(for kind: String) -> String { page + (marks[kind] ?? "") }
}

extension ChatLinkIcon {
    /// The mark of a file: its kind's, else a plain page.
    static func forFile(_ name: String) -> ChatLinkIcon {
        FilePreviewRules.icon(forName: name) ?? .file
    }
}

/// File marks as images, for UIKit views that take one (a chip in a row, a table cell); each is drawn once.
@MainActor
enum ChatFileMarks {
    private static var cache: [String: UIImage] = [:]

    static func image(_ icon: ChatLinkIcon, side: CGFloat, traits: UITraitCollection) -> UIImage {
        let isDark = traits.userInterfaceStyle == .dark
        let key = "\(icon.rawValue)|\(side)|\(isDark)|\(traits.displayScale)"
        if let image = cache[key] { return image }
        let color = icon.color(isDark: isDark, fallback: UIColor.label.resolvedColor(with: traits).cgColor)
        let format = UIGraphicsImageRendererFormat()
        format.scale = traits.displayScale
        let rect = CGRect(x: 0, y: 0, width: side, height: side)
        let image = UIGraphicsImageRenderer(size: rect.size, format: format).image { context in
            icon.draw(in: context.cgContext, rect: rect, color: color)
        }.withRenderingMode(.alwaysOriginal)
        cache[key] = image
        return image
    }
}
