import Foundation
import ImageIO
import Testing
import UIKit
@testable import Gooko

@Suite("Camera photo upload preparation")
struct PhotoUploadPreparationTests {
    private static func makeSolidCGImage(width: Int, height: Int, color: UIColor) throws -> CGImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: format)
        let img = renderer.image { ctx in
            color.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        }
        return try #require(img.cgImage)
    }

    @Test("Downsamples 4000x3000 landscape photo to 2048x1536 JPEG once with 240px preview")
    func downsamplesLandscapeCameraImage() async throws {
        let cg = try Self.makeSolidCGImage(width: 4000, height: 3000, color: .systemTeal)
        let source = UIImage(cgImage: cg, scale: 1, orientation: .up)

        let prepared = try #require(await FileCache.preparePhotoForUpload(image: source, index: 0))
        #expect(prepared.mimeType == "image/jpeg")
        #expect(prepared.fileName.hasSuffix(".jpg"))
        #expect(prepared.data.prefix(3) == Data([0xFF, 0xD8, 0xFF]))

        let decoded = try #require(UIImage(data: prepared.data))
        #expect(Int(decoded.size.width * decoded.scale) == 2048)
        #expect(Int(decoded.size.height * decoded.scale) == 1536)
        #expect(decoded.imageOrientation == .up)

        let preview = try #require(prepared.previewImage)
        #expect(Int(preview.size.width * preview.scale) == 240)
        #expect(Int(preview.size.height * preview.scale) == 180)
    }

    @Test("Bakes EXIF portrait (.right) camera orientation upright when scaling")
    func bakesPortraitCameraOrientation() async throws {
        // Real iPhone portrait captures store landscape sensor pixels (4000x3000) with `.right` orientation.
        let cg = try Self.makeSolidCGImage(width: 4000, height: 3000, color: .systemOrange)
        let portrait = UIImage(cgImage: cg, scale: 1, orientation: .right)

        let prepared = try #require(await FileCache.preparePhotoForUpload(image: portrait, index: 1))
        let decoded = try #require(UIImage(data: prepared.data))
        #expect(decoded.imageOrientation == .up)
        #expect(Int(decoded.size.width * decoded.scale) == 1536)
        #expect(Int(decoded.size.height * decoded.scale) == 2048)

        let preview = try #require(prepared.previewImage)
        #expect(Int(preview.size.width * preview.scale) == 180)
        #expect(Int(preview.size.height * preview.scale) == 240)
    }

    @Test("Preserves native dimensions without upscaling small upright photos")
    func doesNotUpscaleSmallImage() async throws {
        let cg = try Self.makeSolidCGImage(width: 800, height: 600, color: .systemIndigo)
        let small = UIImage(cgImage: cg, scale: 1, orientation: .up)

        let prepared = try #require(await FileCache.preparePhotoForUpload(image: small, index: 0))
        let decoded = try #require(UIImage(data: prepared.data))
        #expect(Int(decoded.size.width * decoded.scale) == 800)
        #expect(Int(decoded.size.height * decoded.scale) == 600)
    }

    @Test("Unreadable photo bytes never fall back to uploading the original")
    func invalidData() async {
        let result = await FileCache.preparePhotoForUpload(rawData: Data([0, 1, 2]), index: 0)
        #expect(result == nil)
    }

    @Test("Photos from the library are re-encoded without GPS metadata")
    func removesLocation() async throws {
        let cg = try Self.makeSolidCGImage(width: 80, height: 60, color: .systemBlue)
        let input = NSMutableData()
        let destination = try #require(CGImageDestinationCreateWithData(input, "public.jpeg" as CFString, 1, nil))
        let gps: [CFString: Any] = [
            kCGImagePropertyGPSLatitude: 1.5, kCGImagePropertyGPSLatitudeRef: "N",
            kCGImagePropertyGPSLongitude: 1.5, kCGImagePropertyGPSLongitudeRef: "E",
        ]
        CGImageDestinationAddImage(destination, cg, [kCGImagePropertyGPSDictionary: gps] as CFDictionary)
        #expect(CGImageDestinationFinalize(destination))
        func hasLocation(_ data: Data) throws -> Bool {
            let source = try #require(CGImageSourceCreateWithData(data as CFData, nil))
            let properties = try #require(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])
            return properties[kCGImagePropertyGPSDictionary] != nil
        }
        #expect(try hasLocation(input as Data))
        let result = try #require(await FileCache.preparePhotoForUpload(rawData: input as Data, index: 0))
        #expect(try !hasLocation(result.data))
    }
}
