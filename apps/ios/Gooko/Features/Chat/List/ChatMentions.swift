import CoreText
import UIKit

/// An assistant a message may mention as `@Name` (display name or id).
struct MentionTarget: Sendable, Equatable {
    let id: String
    let name: String
    let conversationId: String
    var avatar: AvatarSpec? = nil
    /// Its drawn or chosen avatar as an image (made on the main actor); none for a bundled picture or the initials.
    var picture: UIImage? = nil

    /// The person's own assistant is not in the assistant list; it answers to the name it was given (its
    /// conversation's title, "Gooko" until renamed) and opens its conversation (`main_<user>`).
    @MainActor
    static func targets(_ assistants: [AssistantInfo], home: ConversationInfo?) -> [MentionTarget] {
        let name = home?.title.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let own = MentionTarget(
            id: "main", name: name.isEmpty ? "Gooko" : name, conversationId: home?.id ?? "", avatar: home?.avatar,
            picture: picture(home?.avatar, isMain: true))
        return [own]
            + assistants.map {
                MentionTarget(
                    id: $0.id, name: $0.name, conversationId: $0.conversationId, avatar: $0.avatar,
                    picture: picture($0.avatar, isMain: false))
            }
    }

    /// A drawn or chosen avatar as an image; a bundled one is drawn per theme by the chip itself.
    @MainActor
    private static func picture(_ spec: AvatarSpec?, isMain: Bool) -> UIImage? {
        let face = AvatarFace.of(spec, isMain: isMain)
        if case .asset = face { return nil }
        return face.uiImage()
    }
}

/// Which `@Name` in a run of text is a known assistant. The same rules as the desktop's `mentions.ts`.
enum MentionMatcher {
    struct Match: Equatable {
        /// UTF-16 range, from the `@` to the end of the name.
        let range: NSRange
        let target: MentionTarget
    }

    /// Mentions in plain text (no Markdown awareness: the caller leaves out code and links).
    /// `streaming`: a mention ending exactly at the end of the text waits, since the name may still be growing.
    static func find(_ text: String, targets: [MentionTarget], streaming: Bool = false) -> [Match] {
        guard !targets.isEmpty, text.contains("@") else { return [] }
        let source = text as NSString
        let lower = text.lowercased() as NSString
        // A case fold that changes the length would shift every index; such text is rare enough to leave plain.
        guard lower.length == source.length else { return [] }
        let keys = keys(of: targets)
        var out: [Match] = []
        var search = NSRange(location: 0, length: source.length)
        while search.length > 0 {
            let at = source.range(of: "@", range: search).location
            guard at != NSNotFound else { break }
            var next = at + 1
            let before = scalar(before: at, in: source)
            // Not inside a word, an address or a path ("a@b", "x/@y", "@@name").
            if !(isWord(before) || before.map { "@./+-\\".unicodeScalars.contains($0) } == true) {
                for (key, target) in keys {
                    let end = at + 1 + key.length
                    guard end <= lower.length,
                        lower.substring(with: NSRange(location: at + 1, length: key.length)) == key as String
                    else { continue }
                    if isWord(scalar(before: key.length, in: key)) {
                        // The whole word: "@Gookoo" is someone else, and so are "@gooko.com" and "@gooko-2".
                        let after = scalar(at: end, in: source)
                        if isWord(after) { continue }
                        if after == "." || after == "-", isWord(scalar(at: end + 1, in: source)) { continue }
                    }
                    if streaming, end == source.length { continue }
                    out.append(Match(range: NSRange(location: at, length: end - at), target: target))
                    next = end
                    break
                }
            }
            search = NSRange(location: next, length: source.length - next)
        }
        return out
    }

    /// Ranges of text shown as written (a user message) that are code or links: fenced code, a code span, a Markdown
    /// link or image, an autolink, a bare URL. The same rule as the desktop's `opaqueRanges`.
    static func opaqueRanges(_ source: String) -> [NSRange] {
        let text = source as NSString
        var ranges: [NSRange] = []
        var fence: (marker: String, start: Int)?
        var prose = 0
        var offset = 0
        func flush(_ end: Int) {
            guard end > prose else { return }
            for match in opaque.matches(in: source, range: NSRange(location: prose, length: end - prose)) {
                ranges.append(match.range)
            }
        }
        for line in source.components(separatedBy: "\n") {
            let length = (line as NSString).length
            let marker = fenceMarker(line)
            if let open = fence {
                if let marker, marker.hasPrefix(open.marker) {
                    ranges.append(NSRange(location: open.start, length: offset + length - open.start))
                    fence = nil
                    prose = offset + length
                }
            } else if let marker {
                flush(offset)
                fence = (marker, offset)
            }
            offset += length + 1
        }
        if let fence {
            ranges.append(NSRange(location: fence.start, length: text.length - fence.start))
        } else {
            flush(text.length)
        }
        return ranges
    }

    private static let opaque = try! NSRegularExpression(
        pattern: #"(`+)[\s\S]*?\1|!?\[[^\]\n]*\]\([^)\n]*\)|<[^<>\s]+>|https?://[^\s<>]+"#)

    /// The run of three or more backticks or tildes that opens or closes a fence, indented by at most three spaces.
    private static func fenceMarker(_ line: String) -> String? {
        let body = line.drop { $0 == " " }
        guard line.count - body.count <= 3, let first = body.first, first == "`" || first == "~" else { return nil }
        let run = body.prefix { $0 == first }
        return run.count >= 3 ? String(run) : nil
    }

    /// While a reply streams, a mention at the very end may still be growing ("@Star" → "@Starlight"). A word joiner
    /// after its `@` keeps it plain text of the same width until the next character arrives, so nothing jumps.
    static func holdStreamingTail(_ markdown: String, targets: [MentionTarget]) -> String {
        guard !targets.isEmpty, !markdown.isEmpty else { return markdown }
        var maxKeyLen = 0
        for target in targets {
            maxKeyLen = max(maxKeyLen, target.name.count)
        }
        guard let lastAt = markdown.range(of: "@", options: .backwards) else { return markdown }
        let tailDistance = markdown.distance(from: lastAt.lowerBound, to: markdown.endIndex)
        guard tailDistance <= maxKeyLen + 2 else { return markdown }
        let length = (markdown as NSString).length
        guard let last = find(markdown, targets: targets).last, NSMaxRange(last.range) == length else {
            return markdown
        }
        return (markdown as NSString).replacingCharacters(
            in: NSRange(location: last.range.location + 1, length: 0), with: "\u{2060}")
    }

    /// Lowercased names, longest first, so "@Starlight" is never read as "@Star". An id is never a mention: it says
    /// nothing about who is meant.
    private static func keys(of targets: [MentionTarget]) -> [(NSString, MentionTarget)] {
        var seen = Set<String>()
        var keys: [(NSString, MentionTarget)] = []
        for target in targets {
            let key = target.name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            guard !key.isEmpty, seen.insert(key).inserted else { continue }
            keys.append((key as NSString, target))
        }
        return keys.sorted { $0.0.length > $1.0.length }
    }

    private static func scalar(at index: Int, in text: NSString) -> Unicode.Scalar? {
        guard index >= 0, index < text.length else { return nil }
        let unit = text.character(at: index)
        if UTF16.isLeadSurrogate(unit), index + 1 < text.length {
            return text.substring(with: NSRange(location: index, length: 2)).unicodeScalars.first
        }
        return Unicode.Scalar(unit)
    }

    private static func scalar(before index: Int, in text: NSString) -> Unicode.Scalar? {
        guard index > 0, index <= text.length else { return nil }
        if UTF16.isTrailSurrogate(text.character(at: index - 1)), index >= 2 { return scalar(at: index - 2, in: text) }
        return scalar(at: index - 1, in: text)
    }

    /// A letter, digit or underscore of a script written with spaces. Han, kana and Hangul may touch a name on either
    /// side ("交给@Gooko", "@饼干在做周报").
    private static func isWord(_ scalar: Unicode.Scalar?) -> Bool {
        guard let scalar else { return false }
        guard scalar == "_" || CharacterSet.alphanumerics.contains(scalar) else { return false }
        switch scalar.value {
        case 0x1100...0x11FF, 0x2E80...0x9FFF, 0xAC00...0xD7AF, 0xF900...0xFAFF, 0xFF66...0xFF9F, 0x20000...0x3FFFF:
            return false
        default: return true
        }
    }
}

/// The avatar drawn in front of a mentioned assistant's name: the picture the home list shows for it, or its initial.
final class ChatMentionAvatar: NSObject, @unchecked Sendable {
    let asset: String?
    let picture: UIImage?
    let monogram: String

    init(_ target: MentionTarget) {
        picture = target.picture
        // Without a picture drawn already: the bundled one its avatar names (drawn per theme below), else the initial.
        let isMain = ConversationIds.isMain(target.conversationId)
        switch AvatarFace.of(target.avatar, isMain: isMain) {
        case .asset(let name): asset = target.picture == nil ? name : nil
        default: asset = isMain && target.picture == nil ? "GookoAvatar" : nil
        }
        let trimmed = target.name.trimmingCharacters(in: .whitespacesAndNewlines)
        monogram = trimmed.isEmpty ? "A" : String(trimmed.prefix(1)).uppercased()
    }

    static let trailingGap: CGFloat = 3

    /// About the capitals' height, a little more so the picture reads at body size.
    static func side(for font: UIFont) -> CGFloat { (font.capHeight * 1.45).rounded() }

    static func rect(x: CGFloat, baseline: CGFloat, font: UIFont) -> CGRect {
        let side = side(for: font)
        return CGRect(x: x, y: baseline - font.capHeight / 2 - side / 2, width: side, height: side)
    }

    func draw(in ctx: CGContext, rect: CGRect, isDark: Bool) {
        guard rect.width > 0.5, rect.height > 0.5 else { return }
        let ring = (isDark ? UIColor.white : UIColor.black).withAlphaComponent(0.08).cgColor
        ctx.saveGState()
        ctx.addEllipse(in: rect)
        ctx.clip()
        UIGraphicsPushContext(ctx)
        let traits = UITraitCollection(userInterfaceStyle: isDark ? .dark : .light)
        if let picture {
            picture.draw(in: rect)
        } else if let asset, let image = UIImage(named: asset, in: nil, compatibleWith: traits) {
            image.draw(in: rect)
        } else {
            ctx.setFillColor(ChatPalette.assistantBubbleFill.resolvedColor(with: traits).cgColor)
            ctx.fill(rect)
            let letter = NSAttributedString(
                string: monogram,
                attributes: [
                    .font: UIFont.systemFont(ofSize: rect.height * 0.58, weight: .semibold),
                    .foregroundColor: UIColor.label.resolvedColor(with: traits),
                ])
            let size = letter.size()
            letter.draw(at: CGPoint(x: rect.midX - size.width / 2, y: rect.midY - size.height / 2))
        }
        UIGraphicsPopContext()
        ctx.restoreGState()
        ctx.setStrokeColor(ring)
        ctx.setLineWidth(0.5)
        ctx.strokeEllipse(in: rect.insetBy(dx: 0.25, dy: 0.25))
    }
}

enum ChatMention {
    static let scheme = "gooko-mention"

    static func url(conversationId: String) -> URL? {
        var components = URLComponents()
        components.scheme = scheme
        components.host = "open"
        components.queryItems = [URLQueryItem(name: "c", value: conversationId)]
        return components.url
    }

    /// The conversation a tapped chip opens, or nil for an ordinary link.
    static func conversationId(from url: URL) -> String? {
        guard url.scheme == scheme else { return nil }
        return URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "c" }?.value
    }

    /// Turns each known `@Name` of `attributed` that is not part of a link into a chip: the avatar (an object marker
    /// sized by a run delegate, as the link icons are) and the name, tappable through `.link`.
    /// `asWritten`: the text is shown as typed (a user message), so its code spans, fences and links stay plain.
    static func apply(to attributed: NSMutableAttributedString, targets: [MentionTarget], asWritten: Bool = false) {
        guard !targets.isEmpty else { return }
        let matches = MentionMatcher.find(attributed.string, targets: targets)
        guard !matches.isEmpty else { return }
        let opaque = asWritten ? MentionMatcher.opaqueRanges(attributed.string) : []
        for match in matches.reversed()
        where !opaque.contains(where: { NSIntersectionRange($0, match.range).length > 0 }) {
            var linked = false
            attributed.enumerateAttribute(.link, in: match.range) { value, _, stop in
                if value != nil { linked = true; stop.pointee = true }
            }
            guard !linked, let url = url(conversationId: match.target.conversationId) else { continue }
            var attributes = attributed.attributes(at: match.range.location, effectiveRange: nil)
            let font = (attributes[.font] as? UIFont) ?? ChatMetrics.body
            attributes[.link] = url
            let chip = NSMutableAttributedString(string: "\u{2060}\(match.target.name)", attributes: attributes)
            let tenths = Int((ChatMentionAvatar.side(for: font) * 10).rounded())
            var callbacks = CTRunDelegateCallbacks(
                version: kCTRunDelegateVersion1,
                dealloc: { _ in },
                getAscent: { CGFloat(Int(bitPattern: $0)) / 10 * 0.82 },
                getDescent: { CGFloat(Int(bitPattern: $0)) / 10 * 0.18 },
                getWidth: { CGFloat(Int(bitPattern: $0)) / 10 + ChatMentionAvatar.trailingGap }
            )
            attributes[.gookoMention] = ChatMentionAvatar(match.target)
            if let delegate = CTRunDelegateCreate(&callbacks, UnsafeMutableRawPointer(bitPattern: tenths)) {
                attributes[NSAttributedString.Key(kCTRunDelegateAttributeName as String)] = delegate
            }
            chip.insert(NSAttributedString(string: "\u{FFFC}", attributes: attributes), at: 0)
            attributed.replaceCharacters(in: match.range, with: chip)
        }
    }
}

/// Holds a link's action back while the list's context-menu highlight is on screen. A touch on a bubble starts that
/// highlight (a snapshot of the bubble in UIKit's own container above the app's views) before anyone knows whether it
/// is a tap or a long press; navigating under it leaves the snapshot floating over the push.
@MainActor
final class ChatMenuGate {
    /// The highlight and its return take well under this; a highlight UIKit never reports as ended stops counting.
    static let longest: Duration = .milliseconds(450)
    private var since: ContinuousClock.Instant?
    private var pending: (() -> Void)?

    func began() { since = .now }

    func ended() {
        since = nil
        let action = pending
        pending = nil
        action?()
    }

    /// Runs `action` now, or once the highlight in flight is gone; `dismiss` asks UIKit to end it.
    func run(_ action: @escaping () -> Void, dismiss: () -> Void) {
        guard let since, ContinuousClock.now - since < Self.longest else { return action() }
        pending = action
        dismiss()
        Task { [weak self] in
            try? await Task.sleep(for: Self.longest)
            self?.ended()
        }
    }
}

extension ChatHistoryController {
    /// A tapped link or mention: followed once no context-menu highlight of the tapped bubble is on screen.
    func openLink(_ url: URL, rowId: String?) {
        menuGate.run(
            { [weak self] in self?.follow(url, rowId: rowId) },
            dismiss: { self.collectionView.contextMenuInteraction?.dismissMenu() })
    }

    private func follow(_ url: URL, rowId: String?) {
        if let gooko = GookoURI.parse(url.absoluteString) {
            return openGookoURI(gooko, rowId: rowId)
        }
        if let mentioned = ChatMention.conversationId(from: url) {
            // The home screen's navigation goes there, so that Back returns here.
            if mentioned != viewModel.id { appState.pendingMentionConversationId = mentioned }
            return
        }
        guard let resolved = ChatMarkdown.openableURL(from: url) else { return }
        UIApplication.shared.open(resolved, options: [:], completionHandler: nil)
    }
}
