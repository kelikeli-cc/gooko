import CoreImage.CIFilterBuiltins
import Foundation

/// What stands under the line at the end of every shared image. Both parts are placeholders for now, and look like it.
enum ChatShareFooter {
    /// Where the QR code leads. While it is empty, a dashed box stands in the code's place.
    static let link = ""

    /// The words under "Gooko": `chat.share.tagline` in both `Localizable.strings`.
    static var tagline: String { L10n.t("chat.share.tagline") }

    /// One pixel a module: drawn larger without smoothing.
    static func qrCode(_ text: String) -> CGImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage else { return nil }
        return CIContext().createCGImage(output, from: output.extent)
    }
}
