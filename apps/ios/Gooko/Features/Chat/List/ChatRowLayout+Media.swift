import UIKit

extension ChatRowLayoutEngine.Builder {
    /// Resolves one Markdown image block into a `ChatImageNode` via `gooko://files/<id>`, `gooko://fs`, or streaming
    /// pending placeholders. SVG and non-visual files route to a tappable file chip so iOS opens them in QuickLook.
    func appendMarkdownImage(
        alt: String,
        source: String,
        at origin: CGPoint,
        width: CGFloat,
        files: [String: FileObject],
        streaming: Bool = false,
        imageMaxPixelSize: CGFloat,
        imageMaxSize: CGSize,
        imageFallbackSize: CGSize,
        showUnknownImageFallback: Bool,
        into target: inout [ChatNode]
    ) -> CGFloat {
        if let uri = GookoURI.parse(source) {
            switch uri {
            case .file(let id, _, _):
                if let file = files[id] {
                    if !file.isRenderableInlineImage && !file.isVideo {
                        return appendFileChip(
                            name: alt.isEmpty ? file.name : alt,
                            mark: ChatLinkIcon.forFile(file.name),
                            action: .openFile(HostFile(file)),
                            at: origin, width: width, into: &target
                        )
                    }
                    let video: ChatVideoInfo? =
                        file.isVideo
                        ? ChatVideoInfo(
                            fileId: file.id, mediaType: file.mediaType, durationMs: file.durationMs,
                            name: alt.isEmpty ? file.name : alt)
                        : nil
                    let imgNode = ChatImageNode(
                        source: .file(file), alt: alt, maxPixelSize: imageMaxPixelSize, fill: false, video: video)
                    let size = fitted(imgNode.source, max: imageMaxSize, fallback: imageFallbackSize)
                    target.append(
                        .image(CGRect(x: origin.x, y: origin.y, width: size.width, height: size.height), imgNode))
                    return origin.y + size.height
                }
                let fallbackFile = FileObject(id: id, name: alt.isEmpty ? id : alt, mediaType: "image/png", size: 0)
                let imgNode = ChatImageNode(
                    source: .file(fallbackFile), alt: alt, maxPixelSize: imageMaxPixelSize, fill: false)
                let size = fitted(imgNode.source, max: imageMaxSize, fallback: imageFallbackSize)
                target.append(.image(CGRect(x: origin.x, y: origin.y, width: size.width, height: size.height), imgNode))
                return origin.y + size.height
            case .fs(let path, let kind, _, _):
                let name = alt.isEmpty ? (path as NSString).lastPathComponent : alt
                if kind == "dir" || !Self.looksLikeRasterImagePath(path) {
                    return appendFileChip(
                        name: name,
                        mark: kind == "dir" ? nil : ChatLinkIcon.forFile(path),
                        action: .openFile(HostFile(path: path, isDir: kind == "dir")),
                        at: origin, width: width, into: &target
                    )
                }
                let imgNode = ChatImageNode(
                    source: .fs(path: path), alt: alt, maxPixelSize: imageMaxPixelSize, fill: false)
                let size = fitted(imgNode.source, max: imageMaxSize, fallback: imageFallbackSize)
                target.append(.image(CGRect(x: origin.x, y: origin.y, width: size.width, height: size.height), imgNode))
                return origin.y + size.height
            case .pending(_, let name):
                let imgNode = ChatImageNode(
                    source: .pending(path: name), alt: alt, maxPixelSize: imageMaxPixelSize, fill: false)
                let compact = CGSize(
                    width: min(imageFallbackSize.width, 200), height: min(imageFallbackSize.height, 140))
                target.append(
                    .image(CGRect(x: origin.x, y: origin.y, width: compact.width, height: compact.height), imgNode))
                return origin.y + compact.height
            case .unknown:
                let text = ChatMarkdown.label(
                    alt.isEmpty ? source : alt, font: palette.typography.footnote, color: palette.secondaryLabel)
                let label = ChatTextLayout(text, maxWidth: width)
                target.append(.text(CGRect(x: origin.x, y: origin.y, width: width, height: label.size.height), label))
                return origin.y + label.size.height
            }
        }

        if streaming, let path = ChatMarkdown.hostFilePath(raw: source) {
            let imgNode = ChatImageNode(
                source: .pending(path: path), alt: alt, maxPixelSize: imageMaxPixelSize, fill: false)
            let compact = CGSize(width: min(imageFallbackSize.width, 200), height: min(imageFallbackSize.height, 140))
            target.append(
                .image(CGRect(x: origin.x, y: origin.y, width: compact.width, height: compact.height), imgNode))
            return origin.y + compact.height
        }

        if showUnknownImageFallback {
            // A picture on some other server is never fetched by the app (the address could carry what a page told the
            // assistant to leak, and the request tells that server who is reading): it shows as a link to tap.
            let text =
                ChatMarkdown.remoteImageLink(
                    alt: alt, source: source, font: palette.typography.footnote, linkColor: palette.link)
                ?? ChatMarkdown.label(
                    alt.isEmpty ? source : alt, font: palette.typography.footnote, color: palette.secondaryLabel)
            let label = ChatTextLayout(text, maxWidth: width)
            target.append(.text(CGRect(x: origin.x, y: origin.y, width: width, height: label.size.height), label))
            return origin.y + label.size.height
        }
        return origin.y
    }

    /// Renders images collected from a Markdown table as a horizontal `.imageStrip` right under the table.
    func appendTableImageStrip(
        _ items: [(alt: String, source: String)],
        at origin: CGPoint,
        width: CGFloat,
        files: [String: FileObject],
        streaming: Bool = false,
        imageMaxPixelSize: CGFloat,
        into target: inout [ChatNode]
    ) -> CGFloat {
        let rawNodes = items.compactMap {
            makeMarkdownImageNode(
                alt: $0.alt, source: $0.source, files: files, streaming: streaming,
                imageMaxPixelSize: imageMaxPixelSize, fill: false)
        }
        guard !rawNodes.isEmpty else { return origin.y }
        if rawNodes.count == 1 {
            let size = fitted(
                rawNodes[0].source, max: CGSize(width: min(240, width), height: 240),
                fallback: CGSize(width: min(200, width), height: 150))
            target.append(.image(CGRect(x: origin.x, y: origin.y, width: size.width, height: size.height), rawNodes[0]))
            return origin.y + size.height
        }
        let stripNodes = rawNodes.map {
            ChatImageNode(source: $0.source, alt: $0.alt, maxPixelSize: $0.maxPixelSize, fill: true, video: $0.video)
        }
        target.append(.imageStrip(CGRect(x: origin.x, y: origin.y, width: width, height: 150), stripNodes, side: 150))
        return origin.y + 150
    }

    private func appendFileChip(
        name: String,
        mark: ChatLinkIcon?,
        action: ChatAction,
        at origin: CGPoint,
        width: CGFloat,
        into target: inout [ChatNode]
    ) -> CGFloat {
        let textWidth = min(width - 40, Self.measureWidth(name, font: palette.typography.caption))
        let chip = CGRect(x: origin.x, y: origin.y, width: textWidth + 40, height: 28)
        appendFileChip(chip, name: name, mark: mark, action: action, into: &target)
        return chip.maxY
    }

    /// A chip at `chip`: the file's mark (a folder without one), its name, and the whole of it a button.
    private func appendFileChip(
        _ chip: CGRect, name: String, mark: ChatLinkIcon?, action: ChatAction, into target: inout [ChatNode]
    ) {
        target.append(
            .fill(
                chip, color: ChatPalette.assistantBubbleFill, radius: 14, stroke: ChatPalette.assistantBubbleStroke))
        let iconFrame = CGRect(x: chip.minX + 10, y: chip.minY + 6, width: 16, height: 16)
        if let mark {
            target.append(.fileMark(iconFrame, mark))
        } else {
            target.append(.symbol(iconFrame, name: "folder", size: 12, weight: .regular, color: .label))
        }
        target.append(
            labelNode(
                CGRect(x: chip.minX + 30, y: chip.minY + 5, width: chip.width - 40, height: 18), name,
                .captionSecondary, truncation: .byTruncatingMiddle))
        target.append(.tap(chip, action))
    }

    private func makeMarkdownImageNode(
        alt: String, source: String, files: [String: FileObject], streaming: Bool, imageMaxPixelSize: CGFloat,
        fill: Bool
    ) -> ChatImageNode? {
        if let uri = GookoURI.parse(source) {
            switch uri {
            case .file(let id, _, _):
                if let file = files[id] {
                    if !file.isRenderableInlineImage && !file.isVideo { return nil }
                    let video: ChatVideoInfo? =
                        file.isVideo
                        ? ChatVideoInfo(
                            fileId: file.id, mediaType: file.mediaType, durationMs: file.durationMs,
                            name: alt.isEmpty ? file.name : alt)
                        : nil
                    return ChatImageNode(
                        source: .file(file), alt: alt, maxPixelSize: imageMaxPixelSize, fill: fill, video: video)
                }
                let fallback = FileObject(id: id, name: alt.isEmpty ? id : alt, mediaType: "image/png", size: 0)
                return ChatImageNode(source: .file(fallback), alt: alt, maxPixelSize: imageMaxPixelSize, fill: fill)
            case .fs(let path, let kind, _, _):
                guard kind != "dir", Self.looksLikeRasterImagePath(path) else { return nil }
                return ChatImageNode(source: .fs(path: path), alt: alt, maxPixelSize: imageMaxPixelSize, fill: fill)
            case .pending(_, let name):
                return ChatImageNode(
                    source: .pending(path: name), alt: alt, maxPixelSize: imageMaxPixelSize, fill: fill)
            case .unknown:
                return nil
            }
        }
        if streaming, let path = ChatMarkdown.hostFilePath(raw: source) {
            return ChatImageNode(source: .pending(path: path), alt: alt, maxPixelSize: imageMaxPixelSize, fill: fill)
        }
        return nil
    }

    private static func looksLikeRasterImagePath(_ path: String) -> Bool {
        FilePreviewRules.kind(forName: path) == "image"
    }

    /// Lays out right-aligned file chips above a user bubble.
    func appendUserFileChips(
        files: [FileObject],
        maxBubble: CGFloat,
        startY: CGFloat,
        first: inout Bool,
        into target: inout [ChatNode]
    ) -> CGFloat {
        var cy = startY
        let font = palette.typography.caption
        for file in files where !file.isRenderableInlineImage && !file.isVideo {
            if !first { cy += 6 }
            first = false
            let textWidth = min(maxBubble - 40, Self.measureWidth(file.name, font: font))
            let chip = CGRect(x: contentRight - (textWidth + 40), y: cy, width: textWidth + 40, height: 28)
            appendFileChip(
                chip, name: file.name, mark: ChatLinkIcon.forFile(file.name),
                action: .openFile(HostFile(file)),
                into: &target)
            cy += 28
        }
        return cy
    }

    /// The box an image takes: its own aspect when known (from the host's ref or an earlier load), so loading never
    /// changes the row height; otherwise `fallback` (laid out again once the real size is known).
    func fitted(_ source: ChatImageSource, max: CGSize, fallback: CGSize) -> CGSize {
        var aspect = source.aspectRatio
        if aspect == nil, let size = ChatImageSizes.shared.size(for: source.cacheKey) {
            aspect = size.width / size.height
        }
        guard let aspect, aspect > 0 else {
            return CGSize(width: min(fallback.width, max.width), height: min(fallback.height, max.height))
        }
        if FilePreviewRules.isTall(aspect: aspect) {
            // Cut to the top of it (FileCache decodes just that); whole, it would be a sliver or a very long row.
            let side = floor(min(FilePreviewRules.tallImageBox, max.width, max.height))
            return CGSize(width: side, height: side)
        }
        var width = max.width
        var height = width / aspect
        if height > max.height {
            height = max.height
            width = height * aspect
        }
        return CGSize(width: floor(width), height: floor(height))
    }
}
