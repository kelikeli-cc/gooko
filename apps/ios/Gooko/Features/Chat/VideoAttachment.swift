import AVFoundation
import CoreTransferable
import Photos
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// A video picked from Photos, copied out to a temporary file (Photos hands it over as a file, not in memory).
struct PickedMovie: Transferable {
    let url: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(contentType: .movie) { movie in
            SentTransferredFile(movie.url)
        } importing: { received in
            let ext = received.file.pathExtension.isEmpty ? "mov" : received.file.pathExtension
            let copy = FileManager.default.temporaryDirectory.appendingPathComponent(
                "gooko-\(UUID().uuidString).\(ext)")
            try FileManager.default.copyItem(at: received.file, to: copy)
            return PickedMovie(url: copy)
        }
    }
}

/// Videos the owner attaches: copied to a temporary file the upload reads chunk by chunk (a large one never sits in
/// memory whole), named, and given a poster frame for the composer. The host keeps the video, makes its keyframes for
/// the model and plays it back (`src/files/video.ts`), for the formats it knows.
enum VideoAttachment {
    private static let extensions: Set<String> = ["mp4", "m4v", "mov", "webm"]

    struct Prepared: Sendable {
        /// Ours to remove once uploaded.
        let file: URL
        let size: Int
        let name: String
        let mimeType: String
        let poster: UIImage?
    }

    static func isVideo(_ url: URL) -> Bool {
        extensions.contains(url.pathExtension.lowercased())
    }

    static func isVideo(_ item: PhotosPickerItem) -> Bool {
        item.supportedContentTypes.contains { $0.conforms(to: .movie) }
    }

    static func prepare(_ item: PhotosPickerItem, maxBytes: Int) async -> Result<Prepared, Error> {
        do {
            guard let movie = try await item.loadTransferable(type: PickedMovie.self) else {
                throw TransportError.requestFailed(L10n.t("error.video.unreadable"))
            }
            defer { try? FileManager.default.removeItem(at: movie.url) }
            return await prepareLibraryVideo(AVURLAsset(url: movie.url), maxBytes: maxBytes)
        } catch {
            return .failure(error)
        }
    }

    static func prepare(_ photo: PHAsset, maxBytes: Int) async -> Result<Prepared, Error> {
        // The callback hands this read-only asset to one export task. AVAsset predates Sendable.
        struct Movie: @unchecked Sendable { let asset: AVAsset }
        let movie: Movie? = await withCheckedContinuation { continuation in
            let options = PHVideoRequestOptions()
            options.isNetworkAccessAllowed = true
            PHImageManager.default().requestAVAsset(forVideo: photo, options: options) { asset, _, _ in
                continuation.resume(returning: asset.map(Movie.init))
            }
        }
        guard let asset = movie?.asset else {
            return .failure(TransportError.requestFailed(L10n.t("error.video.unreadable")))
        }
        return await prepareLibraryVideo(asset, maxBytes: maxBytes)
    }

    private static func prepareLibraryVideo(_ asset: AVAsset, maxBytes: Int) async -> Result<Prepared, Error> {
        do {
            let copy = try await withoutLocation(asset)
            return await prepared(
                copy, name: "video-\(Int(Date().timeIntervalSince1970)).mov", maxBytes: maxBytes)
        } catch {
            return .failure(error)
        }
    }

    /// PhotoKit and the iOS 26 picker both need location stripped before upload.
    private static func withoutLocation(_ asset: AVAsset, ext: String = "mov") async throws -> URL {
        let copy = FileManager.default.temporaryDirectory.appendingPathComponent("gooko-\(UUID().uuidString).\(ext)")
        let type: AVFileType = ext == "mp4" ? .mp4 : (ext == "m4v" ? .m4v : .mov)
        // A slow-motion video is a composition, which passthrough cannot copy.
        let preset = asset is AVURLAsset ? AVAssetExportPresetPassthrough : AVAssetExportPresetHighestQuality
        guard let session = AVAssetExportSession(asset: asset, presetName: preset) else {
            throw TransportError.requestFailed(L10n.t("error.video.unreadable"))
        }
        session.metadataItemFilter = .forSharing()
        session.metadata = try await asset.load(.metadata).filter {
            $0.identifier != .quickTimeMetadataLocationISO6709 && $0.commonKey != .commonKeyLocation
        }
        do {
            try await session.export(to: copy, as: type)
        } catch {
            try? FileManager.default.removeItem(at: copy)
            throw error
        }
        return copy
    }

    /// A video picked in Files: copied out of its security scope first.
    static func prepare(_ url: URL, maxBytes: Int) async -> Result<Prepared, Error> {
        let accessed = url.startAccessingSecurityScopedResource()
        defer { if accessed { url.stopAccessingSecurityScopedResource() } }
        do {
            let info = try url.resourceValues(forKeys: [.isDirectoryKey, .fileSizeKey])
            if info.isDirectory == true { throw TransportError.requestFailed(L10n.t("error.file.folderUnsupported")) }
            if let size = info.fileSize, size > maxBytes {
                throw PickedFile.tooLarge(maxBytes)
            }
            let ext = url.pathExtension.lowercased()
            let copy: URL
            do {
                // WebM is a file the host can play, not an AVFoundation export format.
                guard ext != "webm" else { throw CocoaError(.featureUnsupported) }
                copy = try await withoutLocation(AVURLAsset(url: url), ext: ext)
            } catch {
                // One AVFoundation cannot copy (WebM, a codec it does not know) goes as it is, as it did before.
                copy = FileManager.default.temporaryDirectory.appendingPathComponent(
                    "gooko-\(UUID().uuidString).\(ext)")
                try FileManager.default.copyItem(at: url, to: copy)
            }
            return await prepared(copy, name: url.lastPathComponent, maxBytes: maxBytes)
        } catch {
            return .failure(error)
        }
    }

    private static func prepared(_ file: URL, name: String, maxBytes: Int) async -> Result<Prepared, Error> {
        let size = (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        guard size > 0, size <= maxBytes else {
            try? FileManager.default.removeItem(at: file)
            return .failure(
                size > 0 ? PickedFile.tooLarge(maxBytes) : TransportError.requestFailed(L10n.t("error.file.empty")))
        }
        let mimeType = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "video/quicktime"
        return .success(Prepared(file: file, size: size, name: name, mimeType: mimeType, poster: await poster(file)))
    }

    /// A frame near the start, for the composer chip.
    static func poster(_ url: URL) async -> UIImage? {
        let generator = AVAssetImageGenerator(asset: AVURLAsset(url: url))
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 320, height: 320)
        guard let frame = try? await generator.image(at: CMTime(seconds: 0.5, preferredTimescale: 600)) else {
            return nil
        }
        return UIImage(cgImage: frame.image)
    }
}
