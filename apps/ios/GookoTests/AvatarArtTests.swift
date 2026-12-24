import Foundation
import Testing
@testable import Gooko

@Suite("Avatar art")
struct AvatarArtTests {
    @Test("An avatar from the server decodes and draws at the size asked")
    @MainActor
    func drawsArt() throws {
        let json =
            ##"{"v":1,"bg":"#192532","mirror":true,"shapes":[{"kind":"path","d":"M72 134 C74 105 94 81 122 81 L91 230 Z","fill":"#D5FA5F"},{"kind":"ellipse","cx":122.5,"cy":133,"rx":26.5,"ry":30.5,"rotate":-7,"fill":"#192532"},{"kind":"circle","cx":130,"cy":122,"r":8,"fill":"#D5FA5F"}]}"##
        let art = try JSONDecoder().decode(AvatarArt.self, from: Data(json.utf8))
        #expect(art.shapes.count == 3)
        #expect(art.mirror == true)
        let image = AvatarArtRenderer.image(art, side: 40)
        #expect(image.size == CGSize(width: 40, height: 40))
        #expect(
            SVGPathParser.parse("M0 0 L10 0 C10 5 5 10 0 10 Z").boundingBox
                == CGRect(x: 0, y: 0, width: 10, height: 10))
    }

    @Test("A broken path the server lets through ends at the break instead of hanging the app")
    func brokenPathEnds() {
        // `parseAvatarArt` (the server) checks the characters of a path, not its grammar.
        for d in ["M0 0 L10 0 10 10 - Z", "M0 0 L10 0 10 10 . 5", "M0 0 L10 0 10 10 Z 3"] {
            #expect(SVGPathParser.parse(d).boundingBox == CGRect(x: 0, y: 0, width: 10, height: 10))
        }
    }

    @Test("An avatar is one AvatarSpec: each kind decodes, and an unknown one reads as the default")
    func decodesSpec() throws {
        func spec(_ json: String) throws -> AvatarSpec {
            try JSONDecoder().decode(AvatarSpec.self, from: Data(json.utf8))
        }
        #expect(try spec(#"{"kind":"preset","id":"starlight"}"#) == .preset("starlight"))
        #expect(AvatarFace.of(.preset("starlight"), isMain: false) == .asset("StarlightAvatar"))
        // A preset this app does not ship (one since dropped) decodes, and shows the default.
        #expect(try spec(#"{"kind":"preset","id":"retired"}"#) == .preset("retired"))
        #expect(AvatarFace.of(.preset("retired"), isMain: false) == .initials)
        #expect(AvatarFace.of(.preset("retired"), isMain: true) == .asset("GookoAvatar"))
        #expect(try spec(#"{"kind":"image","fileId":"abc"}"#) == .image(fileId: "abc"))
        #expect(try spec(#"{"kind":"monogram"}"#) == .monogram)
        #expect(try spec(#"{"kind":"hologram"}"#) == .monogram)
        if case .art(let art) = try spec(##"{"kind":"art","art":{"v":1,"bg":"#7A5CFF","shapes":[]}}"##) {
            #expect(art.bg == "#7A5CFF")
        } else {
            Issue.record("expected art")
        }
        #expect(AvatarFace.of(nil, isMain: true) == .asset("GookoAvatar"))
        #expect(AvatarFace.of(nil, isMain: false) == .initials)
        #expect(AvatarFace.of(.preset("gooko"), isMain: false) == .initials)
        #expect(AvatarFace.of(.image(fileId: "abc"), isMain: false) == .image("abc"))
    }
}
