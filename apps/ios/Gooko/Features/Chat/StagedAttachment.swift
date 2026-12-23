import Foundation
import UIKit

/// One staged attachment (photo or file) being uploaded or edited in the chat composer.
public struct StagedAttachment: Identifiable, Equatable, Sendable {
    public let id: UUID
    /// Name, picture and size are known only once a picture is read (it is in the tray from the moment it is picked).
    public var name: String
    public var previewImage: UIImage?
    public var byteSize: Int?
    /// A video: `previewImage` is its poster frame.
    public let isVideo: Bool
    /// A photo or video: shown as a picture, with a placeholder until its preview is read.
    public let isPicture: Bool
    /// The Photos item it came from in the attach sheet, which keeps it selected there.
    public let assetId: String?
    public var uploadedFile: FileObject?
    public var uploadProgress: Double
    public var error: String?
    /// What to send again, kept only while an upload is in a failed state so tapping the chip retries immediately: a
    /// picture's bytes, or the temporary copy of any other file.
    public var retryData: Data?
    public var retryFile: URL?
    public var retryMimeType: String?

    public var canRetry: Bool {
        error != nil && (retryData != nil || retryFile != nil) && retryMimeType != nil
    }

    public static func == (lhs: StagedAttachment, rhs: StagedAttachment) -> Bool {
        lhs.id == rhs.id
            // A picture loaded later (a draft's attachment from another device) must reach the composer's tray.
            && lhs.previewImage === rhs.previewImage
            && lhs.name == rhs.name
            && lhs.byteSize == rhs.byteSize
            && lhs.uploadedFile?.id == rhs.uploadedFile?.id
            && lhs.uploadProgress == rhs.uploadProgress
            && lhs.error == rhs.error
            && lhs.canRetry == rhs.canRetry
    }

    public init(
        id: UUID = UUID(),
        name: String,
        previewImage: UIImage? = nil,
        byteSize: Int? = nil,
        isVideo: Bool = false,
        isPicture: Bool = false,
        assetId: String? = nil
    ) {
        self.id = id
        self.name = name
        self.previewImage = previewImage
        self.byteSize = byteSize
        self.isVideo = isVideo
        self.isPicture = isPicture || isVideo || previewImage != nil
        self.assetId = assetId
        self.uploadedFile = nil
        self.uploadProgress = 0
        self.error = nil
    }
}
