import UIKit

extension ChatTextLayout {
    /// A link that shows its own URL breaks after any character, filling the line (as Telegram and iMessage do). Core
    /// Text breaks a URL only after `/`, so `说明：https://column.example.com/p/1234…` left `https://` alone at the end
    /// of a line and the rest on two more. Zero-width spaces carry the link's attributes; the URL opened is the
    /// attribute's, and copying takes the message's Markdown, so neither sees them.
    static func breakableURLs(_ attributed: NSAttributedString) -> NSAttributedString {
        guard attributed.length > 0 else { return attributed }
        let ns = attributed.string as NSString
        var urls: [NSRange] = []
        attributed.enumerateAttribute(.link, in: NSRange(location: 0, length: attributed.length)) { value, range, _ in
            guard value != nil else { return }
            // Past a link icon (an attachment and a word joiner) to the words shown.
            var start = range.location
            while start < range.location + range.length, [0xFFFC, 0x2060].contains(ns.character(at: start)) {
                start += 1
            }
            let shown = NSRange(location: start, length: range.location + range.length - start)
            let text = ns.substring(with: shown).lowercased()
            if text.hasPrefix("http://") || text.hasPrefix("https://") || text.hasPrefix("www.") { urls.append(shown) }
        }
        guard !urls.isEmpty else { return attributed }
        let out = NSMutableAttributedString(attributedString: attributed)
        for range in urls.reversed() {
            var breaks: [Int] = []
            var index = range.location
            while index < range.location + range.length {
                index += ns.rangeOfComposedCharacterSequence(at: index).length
                if index < range.location + range.length { breaks.append(index) }
            }
            for at in breaks.reversed() {
                out.insert(
                    NSAttributedString(string: "\u{200B}", attributes: out.attributes(at: at - 1, effectiveRange: nil)),
                    at: at)
            }
        }
        return out
    }
}
