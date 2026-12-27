import ImageIO
import UIKit
import UniformTypeIdentifiers

/// Draws a `ChatShareLayout` into a PNG file, off the main thread. Not through `ChatTextRenderer`: its cache belongs to
/// what is on screen.
enum ChatShareImage {
    /// In pixels, about eleven screens of a phone. Longer than this it is refused, never cut or made coarser: drawing it
    /// takes 4 bytes a pixel at once (170 MB and 0.7 s measured at this height), and so does opening it in the app it is
    /// sent to.
    static let maxHeight: CGFloat = 30_000

    enum Failure: Error {
        case tooLong
        case notDrawn
    }

    static func fits(_ layout: ChatShareLayout) -> Bool {
        layout.size.height * ChatShareLayout.scale <= maxHeight
    }

    /// - Parameter pictures: by `cacheKey`; one that is missing is drawn as an empty box that says so.
    static func write(_ layout: ChatShareLayout, pictures: [String: UIImage], to url: URL) throws {
        guard fits(layout) else { throw Failure.tooLong }
        let scale = ChatShareLayout.scale
        let width = Int(layout.size.width * scale)
        let height = Int(layout.size.height * scale)
        let rowBytes = width * 4
        let space = CGColorSpace(name: CGColorSpace.sRGB)!
        let info = CGImageAlphaInfo.noneSkipFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
        // The image reads the very bytes that were drawn: `makeImage()` would hold them twice.
        let bytes = UnsafeMutableRawPointer.allocate(byteCount: rowBytes * height, alignment: 64)
        defer { bytes.deallocate() }
        guard
            let ctx = CGContext(
                data: bytes, width: width, height: height, bitsPerComponent: 8, bytesPerRow: rowBytes, space: space,
                bitmapInfo: info),
            let provider = CGDataProvider(
                dataInfo: nil, data: bytes, size: rowBytes * height, releaseData: { _, _, _ in })
        else { throw Failure.notDrawn }
        ctx.translateBy(x: 0, y: CGFloat(height))
        ctx.scaleBy(x: scale, y: -scale)
        UIGraphicsPushContext(ctx)
        defer { UIGraphicsPopContext() }
        try draw(layout, pictures: pictures, in: ctx)
        try Task.checkCancellation()
        ctx.flush()
        guard
            let image = CGImage(
                width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: rowBytes,
                space: space, bitmapInfo: CGBitmapInfo(rawValue: info), provider: provider, decode: nil,
                shouldInterpolate: false, intent: .defaultIntent),
            let file = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)
        else { throw Failure.notDrawn }
        CGImageDestinationAddImage(file, image, nil)
        guard CGImageDestinationFinalize(file) else { throw Failure.notDrawn }
    }

    private static func draw(_ layout: ChatShareLayout, pictures: [String: UIImage], in ctx: CGContext) throws {
        let traits = ChatShareLayout.traits()
        func color(_ color: UIColor) -> CGColor { color.resolvedColor(with: traits).cgColor }
        ctx.setFillColor(layout.palette.background)
        ctx.fill(CGRect(origin: .zero, size: layout.size))
        for node in layout.nodes {
            try Task.checkCancellation()
            switch node {
            case .fill(let frame, let fill, let radius, let stroke):
                ctx.setFillColor(color(fill))
                rounded(frame, radius, in: ctx) { ctx.fillPath() }
                if let stroke { outline(frame, radius, color(stroke), in: ctx) }
            case .text(let frame, let text):
                within(frame, ctx) { text.draw(in: ctx) }
            case .table(let frame, let table):
                ctx.saveGState()
                rounded(frame, 10, in: ctx) { ctx.clip() }
                ctx.translateBy(x: frame.minX, y: frame.minY)
                // Wider than its place: smaller, and as sharp, as it is drawn and not a picture.
                let fit = min(1, frame.width / table.size.width)
                ctx.scaleBy(x: fit, y: fit)
                table.draw(in: ctx, clip: nil)
                ctx.restoreGState()
                outline(frame, 10, color(UIColor.separator.fading(0.6)), in: ctx)
            case .symbol(let frame, let name, let size, let weight, let tint):
                symbol(name, size: size, weight: weight, tint: tint.resolvedColor(with: traits), in: frame)
            case .fileMark(let frame, let icon):
                icon.draw(in: ctx, rect: frame, color: icon.color(isDark: false, fallback: layout.palette.label))
            case .image(let frame, let node):
                picture(node, pictures[node.source.cacheKey], in: frame, layout.palette, ctx)
            // Not in a `ChatShareLayout`: what scrolls, runs or is pressed.
            case .spinner, .code, .imageStrip, .scrollText, .button, .tap, .fade: break
            }
        }
        ctx.saveGState()
        rounded(layout.logo, 11, in: ctx) { ctx.clip() }
        ctx.interpolationQuality = .high
        UIImage(named: "GookoLogo")?.draw(in: layout.logo)
        ctx.restoreGState()
        qrCode(layout, in: ctx)
    }

    private static func within(_ frame: CGRect, _ ctx: CGContext, _ draw: () -> Void) {
        ctx.saveGState()
        ctx.translateBy(x: frame.minX, y: frame.minY)
        draw()
        ctx.restoreGState()
    }

    private static func rounded(_ frame: CGRect, _ radius: CGFloat, in ctx: CGContext, _ then: () -> Void) {
        ctx.beginPath()
        if radius > 0 {
            ctx.addPath(UIBezierPath(roundedRect: frame, cornerRadius: radius).cgPath)
        } else {
            ctx.addRect(frame)
        }
        then()
    }

    private static func outline(_ frame: CGRect, _ radius: CGFloat, _ color: CGColor, in ctx: CGContext) {
        ctx.setStrokeColor(color)
        ctx.setLineWidth(0.5)
        rounded(frame.insetBy(dx: 0.25, dy: 0.25), max(0, radius - 0.25), in: ctx) { ctx.strokePath() }
    }

    private static func symbol(
        _ name: String, size: CGFloat, weight: UIImage.SymbolWeight, tint: UIColor, in frame: CGRect
    ) {
        let configuration = UIImage.SymbolConfiguration(pointSize: size, weight: weight)
        guard
            let image = UIImage(systemName: name, withConfiguration: configuration)?
                .withTintColor(tint, renderingMode: .alwaysOriginal)
        else { return }
        image.draw(at: CGPoint(x: frame.midX - image.size.width / 2, y: frame.midY - image.size.height / 2))
    }

    private static func picture(
        _ node: ChatImageNode, _ image: UIImage?, in frame: CGRect, _ palette: ChatPalette, _ ctx: CGContext
    ) {
        ctx.saveGState()
        rounded(frame, 8, in: ctx) { ctx.clip() }
        ctx.setFillColor(palette.pillFill)
        ctx.fill(frame)
        if let image {
            ctx.interpolationQuality = .high
            image.draw(in: frame)
        } else {
            let words = ChatTextLayout(
                ChatMarkdown.label(
                    L10n.t("chat.share.missingPicture"), font: palette.typography.caption,
                    color: palette.secondaryLabel), maxWidth: frame.width - 8)
            let origin = CGPoint(x: frame.midX - words.size.width / 2, y: frame.midY - words.size.height / 2)
            within(CGRect(origin: origin, size: words.size), ctx) { words.draw(in: ctx) }
        }
        ctx.restoreGState()
        outline(frame, 8, palette.separator, in: ctx)
        guard node.video != nil, image != nil else { return }
        let badge = CGRect(x: frame.midX - 20, y: frame.midY - 20, width: 40, height: 40)
        ctx.setFillColor(UIColor.black.withAlphaComponent(0.45).cgColor)
        ctx.fillEllipse(in: badge)
        symbol("play.fill", size: 16, weight: .medium, tint: .white, in: badge.offsetBy(dx: 1, dy: 0))
    }

    /// Whole pixels a module, so that its edges stay sharp.
    private static func qrCode(_ layout: ChatShareLayout, in ctx: CGContext) {
        guard !layout.link.isEmpty, let code = ChatShareFooter.qrCode(layout.link) else {
            ctx.saveGState()
            ctx.setLineDash(phase: 0, lengths: [3, 2.5])
            ctx.setStrokeColor(layout.palette.secondaryLabel)
            ctx.setLineWidth(1)
            rounded(layout.qr.insetBy(dx: 0.5, dy: 0.5), 8, in: ctx) { ctx.strokePath() }
            ctx.restoreGState()
            return
        }
        let module = max(1, floor(layout.qr.width * ChatShareLayout.scale / CGFloat(code.width)))
        let side = module * CGFloat(code.width) / ChatShareLayout.scale
        ctx.saveGState()
        ctx.interpolationQuality = .none
        UIImage(cgImage: code).draw(
            in: CGRect(x: layout.qr.maxX - side, y: layout.qr.midY - side / 2, width: side, height: side))
        ctx.restoreGState()
    }
}
