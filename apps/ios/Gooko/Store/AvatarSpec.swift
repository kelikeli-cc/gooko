import Observation
import SwiftUI
import UIKit

/// How a person's Gooko or one of their assistants looks (the server's `AvatarSpec`, src/avatar-spec.ts).
public enum AvatarSpec: Codable, Sendable, Equatable, Hashable {
    /// A picture that comes with Gooko: "gooko" (a person's own Gooko only) or "starlight". An id this app does not
    /// ship (one since dropped) shows the default (`AvatarFace.of`).
    case preset(String)
    case art(AvatarArt)
    /// A picture the person chose, kept in the server's file store (a square PNG, at most 512 px).
    case image(fileId: String)
    case monogram

    private enum CodingKeys: String, CodingKey { case kind, id, art, fileId }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        switch try c.decode(String.self, forKey: .kind) {
        case "preset": self = .preset(try c.decode(String.self, forKey: .id))
        case "art": self = .art(try c.decode(AvatarArt.self, forKey: .art))
        case "image": self = .image(fileId: try c.decode(String.self, forKey: .fileId))
        // A kind from a newer server reads as the default rather than failing the whole list.
        default: self = .monogram
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .preset(let id): try c.encode("preset", forKey: .kind); try c.encode(id, forKey: .id)
        case .art(let art): try c.encode("art", forKey: .kind); try c.encode(art, forKey: .art)
        case .image(let fileId): try c.encode("image", forKey: .kind); try c.encode(fileId, forKey: .fileId)
        case .monogram: try c.encode("monogram", forKey: .kind)
        }
    }

    /// The chosen picture's file id, when it is one.
    var fileId: String? {
        if case .image(let id) = self { return id }
        return nil
    }
}

/// What an avatar shows here: a bundled picture, a drawn one, a chosen picture, or the initials.
enum AvatarFace: Hashable {
    case asset(String)
    case art(AvatarArt)
    case image(String)
    case initials

    /// Left out, a person's own Gooko (`isMain`) shows Gooko's picture and an assistant its initials.
    static func of(_ spec: AvatarSpec?, isMain: Bool) -> AvatarFace {
        switch spec {
        case .preset("starlight"): return .asset("StarlightAvatar")
        case .art(let art): return .art(art)
        case .image(let id): return .image(id)
        default: return isMain ? .asset("GookoAvatar") : .initials
        }
    }

    /// The letter `initials` shows for a name.
    static func initial(of name: String) -> String {
        let letter = name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(1).uppercased()
        return letter.isEmpty ? "A" : letter
    }

    /// The face as an image now: a chosen picture only once it has loaded (`AvatarImages`).
    @MainActor
    func uiImage(side: CGFloat = 96) -> UIImage? {
        switch self {
        case .asset(let name): return UIImage(named: name)
        case .art(let art): return AvatarArtRenderer.image(art, side: side)
        case .image(let id): return AvatarImages.shared.image(id)
        case .initials: return nil
        }
    }
}

/// The chosen pictures the avatars show, loaded once each through the media cache (so they are on disk across
/// launches and while offline) and observed by the views that draw them.
@MainActor
@Observable
final class AvatarImages {
    static let shared = AvatarImages()

    private var images: [String: UIImage] = [:]
    @ObservationIgnored private var loading: Set<String> = []

    func image(_ fileId: String) -> UIImage? { images[fileId] }

    func clearAll() {
        images.removeAll()
        loading.removeAll()
    }

    /// Loads the pictures not loaded yet; one that fails is tried again the next time it is wanted.
    func want(_ ids: Set<String>, cache: FileCache, fetch: @escaping @Sendable (String) async throws -> Data) {
        for id in ids where images[id] == nil && !loading.contains(id) {
            loading.insert(id)
            Task {
                defer { loading.remove(id) }
                if let image = try? await cache.image(
                    for: "file:\(id)", maxPixelSize: 256, fetcher: { _ in try await fetch(id) })
                {
                    images[id] = image
                }
            }
        }
    }
}

/// An avatar in SwiftUI, filling its frame; `initials` stands in for the initials, and for a chosen picture while it
/// loads (a person's own Gooko shows Gooko's picture meanwhile).
struct AvatarPicture<Initials: View>: View {
    let spec: AvatarSpec?
    let isMain: Bool
    @ViewBuilder let initials: () -> Initials

    var body: some View {
        let face = AvatarFace.of(spec, isMain: isMain)
        if case .asset(let name) = face {
            Image(name).resizable().scaledToFill().allowsHitTesting(false)
        } else if let image = face.uiImage() {
            Image(uiImage: image).resizable().scaledToFill().allowsHitTesting(false)
        } else if isMain {
            Image("GookoAvatar").resizable().scaledToFill().allowsHitTesting(false)
        } else {
            initials()
        }
    }
}

/// An assistant as a circle: its picture, or its initial. `spec` is the assistant's own (Gooko's is its conversation's).
struct AssistantAvatar: View {
    let conversation: ConversationInfo
    let spec: AvatarSpec?
    var font = GookoFont.bodySemibold

    var body: some View {
        let isMain = conversation.kind == "main"
        AvatarPicture(spec: isMain ? conversation.avatar : spec, isMain: isMain) {
            Text(AvatarFace.initial(of: conversation.title))
                .font(font)
                .foregroundStyle(.primary)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color(uiColor: ChatPalette.assistantBubbleFill))
        }
        .clipShape(Circle())
        .overlay { Circle().strokeBorder(Color.primary.opacity(0.08), lineWidth: 0.5) }
    }
}
