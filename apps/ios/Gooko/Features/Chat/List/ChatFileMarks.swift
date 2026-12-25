import CoreGraphics
import Foundation
import UIKit

/// The shapes of the file marks: `src/shared/file-icons.json`, which the desktop app draws too (`LinkBrandIcon.tsx`).
/// Outlines on a 24x24 grid, drawn in the kind's color; a few have a small filled part.
struct ChatFileMarkShapes: Decodable, Sendable {
    struct Mark: Decodable, Sendable {
        let line: String
        let fill: String?
        /// Where it is drawn from left to right on the grid: in text the empty sides are cut.
        let span: [CGFloat]
    }

    let strokeWidth: CGFloat
    /// In text the line is as thick as the medium weight of the link.
    let textStrokeWidth: CGFloat
    let marks: [String: Mark]

    static let shared = SharedTable.load(
        "file-icons", empty: ChatFileMarkShapes(strokeWidth: 0, textStrokeWidth: 0, marks: [:]))

    /// The mark as one shape to fill, its line at full width; nil for a kind that is not a file's.
    func path(for kind: String, inText: Bool = false) -> CGPath? {
        guard let mark = marks[kind] else { return nil }
        let line = SVGPathParser.parse(mark.line).copy(
            strokingWithWidth: inText ? textStrokeWidth : strokeWidth, lineCap: .round, lineJoin: .round, miterLimit: 10
        )
        // A union: in one path, a part drawn the other way round than the line leaves a gap where they overlap.
        return mark.fill.map { line.union(SVGPathParser.parse($0)) } ?? line
    }
}

extension ChatLinkIcon {
    /// The mark of a file: its kind's, else a plain page.
    static func forFile(_ name: String) -> ChatLinkIcon {
        FilePreviewRules.icon(forName: name) ?? .file
    }

    /// The mark beside a link to a file of the host; a folder has none, nor has a file this message does not know.
    static func forHostLink(_ url: URL, files: [String: FileObject]) -> ChatLinkIcon? {
        switch GookoURI.parse(url.absoluteString) {
        case .file(let id, _, _): files[id].map { forFile($0.name) }
        case .fs(let path, let kind, _, _): kind == "dir" ? nil : forFile(path)
        case .pending, .unknown, nil: nil
        }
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
