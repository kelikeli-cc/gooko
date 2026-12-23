import UIKit

/// One shape of an avatar in a 320 × 320 square (the server's src/avatar.ts).
public enum AvatarShape: Codable, Sendable, Equatable, Hashable {
    case path(d: String, fill: String)
    case circle(cx: Double, cy: Double, r: Double, fill: String)
    case ellipse(cx: Double, cy: Double, rx: Double, ry: Double, rotate: Double?, fill: String)

    private enum CodingKeys: String, CodingKey { case kind, d, fill, cx, cy, r, rx, ry, rotate }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let fill = try c.decode(String.self, forKey: .fill)
        switch try c.decode(String.self, forKey: .kind) {
        case "path": self = .path(d: try c.decode(String.self, forKey: .d), fill: fill)
        case "circle":
            self = .circle(
                cx: try c.decode(Double.self, forKey: .cx), cy: try c.decode(Double.self, forKey: .cy),
                r: try c.decode(Double.self, forKey: .r), fill: fill)
        default:
            self = .ellipse(
                cx: try c.decode(Double.self, forKey: .cx), cy: try c.decode(Double.self, forKey: .cy),
                rx: try c.decode(Double.self, forKey: .rx), ry: try c.decode(Double.self, forKey: .ry),
                rotate: try c.decodeIfPresent(Double.self, forKey: .rotate), fill: fill
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .path(let d, let fill):
            try c.encode("path", forKey: .kind); try c.encode(d, forKey: .d); try c.encode(fill, forKey: .fill)
        case .circle(let cx, let cy, let r, let fill):
            try c.encode("circle", forKey: .kind); try c.encode(cx, forKey: .cx); try c.encode(cy, forKey: .cy);
            try c.encode(r, forKey: .r); try c.encode(fill, forKey: .fill)
        case .ellipse(let cx, let cy, let rx, let ry, let rotate, let fill):
            try c.encode("ellipse", forKey: .kind); try c.encode(cx, forKey: .cx); try c.encode(cy, forKey: .cy)
            try c.encode(rx, forKey: .rx); try c.encode(ry, forKey: .ry);
            try c.encodeIfPresent(rotate, forKey: .rotate); try c.encode(fill, forKey: .fill)
        }
    }
}

/// An avatar in Gooko's style: a background and a few flat shapes, drawn here the way the desktop draws its SVG.
public struct AvatarArt: Codable, Sendable, Equatable, Hashable {
    public let v: Int
    public let bg: String
    public var mirror: Bool? = nil
    public let shapes: [AvatarShape]
}

private final class AvatarCacheKey: NSObject {
    let art: AvatarArt
    let sidePx: Int

    init(art: AvatarArt, side: CGFloat) {
        self.art = art
        self.sidePx = Int((side * 10).rounded())
    }

    override var hash: Int {
        var hasher = Hasher()
        hasher.combine(art)
        hasher.combine(sidePx)
        return hasher.finalize()
    }

    override func isEqual(_ object: Any?) -> Bool {
        guard let other = object as? AvatarCacheKey else { return false }
        return sidePx == other.sidePx && art == other.art
    }
}

@MainActor
enum AvatarArtRenderer {
    private static let cache = NSCache<AvatarCacheKey, UIImage>()

    /// The avatar drawn at `side` points (square), cached.
    static func image(_ art: AvatarArt, side: CGFloat = 96) -> UIImage {
        let key = AvatarCacheKey(art: art, side: side)
        if let hit = cache.object(forKey: key) { return hit }
        let image = UIGraphicsImageRenderer(size: CGSize(width: side, height: side)).image { context in
            let cg = context.cgContext
            cg.setFillColor(color(art.bg).cgColor)
            cg.fill(CGRect(x: 0, y: 0, width: side, height: side))
            cg.scaleBy(x: side / 320, y: side / 320)
            if art.mirror == true {
                cg.translateBy(x: 320, y: 0)
                cg.scaleBy(x: -1, y: 1)
            }
            for shape in art.shapes { draw(shape, in: cg) }
        }
        cache.setObject(image, forKey: key)
        return image
    }

    private static func draw(_ shape: AvatarShape, in cg: CGContext) {
        switch shape {
        case .path(let d, let fill):
            cg.setFillColor(color(fill).cgColor)
            cg.addPath(path(d))
            cg.fillPath()
        case .circle(let cx, let cy, let r, let fill):
            cg.setFillColor(color(fill).cgColor)
            cg.fillEllipse(in: CGRect(x: cx - r, y: cy - r, width: r * 2, height: r * 2))
        case .ellipse(let cx, let cy, let rx, let ry, let rotate, let fill):
            cg.saveGState()
            cg.translateBy(x: cx, y: cy)
            if let rotate { cg.rotate(by: rotate * .pi / 180) }
            cg.setFillColor(color(fill).cgColor)
            cg.fillEllipse(in: CGRect(x: -rx, y: -ry, width: rx * 2, height: ry * 2))
            cg.restoreGState()
        }
    }

    /// `M x y`, `C x1 y1 x2 y2 x y`, `L x y` and `Z`, the commands the avatars use.
    static func path(_ d: String) -> CGPath {
        let path = CGMutablePath()
        // A command letter may touch its first number ("M72 134 C74 …").
        let spaced = d.replacingOccurrences(of: "([MCLZ])", with: " $1 ", options: .regularExpression)
        var tokens = spaced.split(whereSeparator: { $0 == " " }).makeIterator()
        func number() -> CGFloat { CGFloat(Double(tokens.next() ?? "0") ?? 0) }
        func point() -> CGPoint { let x = number(); return CGPoint(x: x, y: number()) }
        while let command = tokens.next() {
            switch command {
            case "M": path.move(to: point())
            case "L": path.addLine(to: point())
            case "C":
                let c1 = point(), c2 = point()
                path.addCurve(to: point(), control1: c1, control2: c2)
            case "Z": path.closeSubpath()
            default: continue
            }
        }
        return path
    }

    nonisolated static func color(_ hex: String) -> UIColor {
        let value = UInt32(hex.dropFirst(), radix: 16) ?? 0
        return UIColor(
            red: CGFloat((value >> 16) & 0xFF) / 255, green: CGFloat((value >> 8) & 0xFF) / 255,
            blue: CGFloat(value & 0xFF) / 255, alpha: 1)
    }
}
