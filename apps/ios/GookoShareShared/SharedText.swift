import Foundation

enum SharedText {
    /// One message text out of what an app shares beside files: the title or caption it gives, the text, the links.
    /// Apps repeat themselves (a caption that is the text, a text that ends in the link): what another part already
    /// says is left out.
    static func compose(caption: String?, texts: [String], links: [URL]) -> String {
        let parts = ([caption ?? ""] + texts + links.map(\.absoluteString))
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        var kept: [String] = []
        for (index, part) in parts.enumerated() where !part.isEmpty && !kept.contains(part) {
            let saidElsewhere = parts.enumerated().contains {
                $0.offset != index && $0.element != part && $0.element.contains(part)
            }
            if !saidElsewhere { kept.append(part) }
        }
        return kept.joined(separator: "\n")
    }
}
