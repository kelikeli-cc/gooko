import CryptoKit
import Foundation
import ImageIO
import OSLog
import Synchronization
import UIKit
import UniformTypeIdentifiers

public struct PreparedPhotoUpload: Sendable {
    public let data: Data
    public let mimeType: String
    public let fileName: String
    public let previewImage: UIImage?
}

/// A decoded picture, and the size of the whole one: a tall picture may have been cut to its top (`topOnly`).
public final class DecodedImage: @unchecked Sendable {
    public let image: UIImage
    public let fullSize: CGSize

    init(image: UIImage, fullSize: CGSize) {
        self.image = image
        self.fullSize = fullSize
    }

    fileprivate var cost: Int {
        max(1, Int(image.size.width * image.size.height * image.scale * image.scale * 4))
    }
}

/// Actor-isolated content-addressed file cache with:
/// - Single thread-safe NSCache memory tier (synchronous same-frame lookups for UIKit cells, cleared on memory warning).
/// - Three isolated disk subdirectories under `Caches/GookoFileCache/`:
///   - `thumbs/<id>.thumb2` (thumbnails & video posters, never collides with video blobs)
///   - `blobs/<id><ext>` (immutable full blobs, videos, documents)
///   - `open/<id>/<sanitizedDisplayName>` (APFS zero-copy hardlink for QLPreviewController with original display name & UTI)
public actor FileCache {
    public static let maxDiskBytes: Int = 100 * 1024 * 1024
    private static let logger = Logger(subsystem: AppIdentity.bundleID, category: "file-cache")

    private struct PinnedEntry: @unchecked Sendable {
        let key: String
        let image: UIImage
    }

    private final class SendableImageCache: @unchecked Sendable {
        let storage: NSCache<NSString, DecodedImage> = {
            let cache = NSCache<NSString, DecodedImage>()
            cache.totalCostLimit = 40 * 1024 * 1024
            return cache
        }()

        func object(forKey key: String) -> DecodedImage? {
            storage.object(forKey: key as NSString)
        }

        func setObject(_ image: DecodedImage, forKey key: String) {
            storage.setObject(image, forKey: key as NSString, cost: image.cost)
        }

        func removeAllObjects() {
            storage.removeAllObjects()
        }
    }

    private nonisolated let memoryCache = SendableImageCache()
    private nonisolated let pinnedEntry = Mutex<PinnedEntry?>(nil)

    private struct InFlightRaw {
        let id: UInt64
        let task: Task<Data, Error>
        var waiters: [UUID: CheckedContinuation<Data, Error>] = [:]
    }

    private nonisolated let rootDirectory: URL
    private nonisolated let thumbsDirectory: URL
    private nonisolated let blobsDirectory: URL
    private nonisolated let openDirectory: URL
    private var inFlightRaw: [String: InFlightRaw] = [:]
    private var nextInFlightId: UInt64 = 0
    private var writesSincePrune = 0
    private var writtenBytesSincePrune = 0
    private var isPruningDisk = false
    nonisolated(unsafe) private var memoryWarningTask: Task<Void, Never>?

    public init(baseDirectory: URL? = nil) {
        let base =
            baseDirectory
            ?? FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let root = base.appendingPathComponent("GookoFileCache", isDirectory: true)
        self.rootDirectory = root
        self.thumbsDirectory = root.appendingPathComponent("thumbs", isDirectory: true)
        self.blobsDirectory = root.appendingPathComponent("blobs", isDirectory: true)
        self.openDirectory = root.appendingPathComponent("open", isDirectory: true)

        let fm = FileManager.default
        try? fm.createDirectory(at: thumbsDirectory, withIntermediateDirectories: true)
        try? fm.createDirectory(at: blobsDirectory, withIntermediateDirectories: true)
        try? fm.createDirectory(at: openDirectory, withIntermediateDirectories: true)

        memoryWarningTask = Task { [weak self] in
            for await _ in NotificationCenter.default.notifications(
                named: UIApplication.didReceiveMemoryWarningNotification)
            {
                guard !Task.isCancelled else { break }
                await self?.clearMemoryCache()
            }
        }
    }

    deinit {
        memoryWarningTask?.cancel()
    }

    public func clearMemoryCache() {
        memoryCache.removeAllObjects()
        clearPinned()
    }

    /// Wipes both memory and disk caches (called on unpair or revocation).
    public func clearAll() {
        memoryCache.removeAllObjects()
        clearPinned()
        for entry in inFlightRaw.values {
            entry.task.cancel()
            for waiter in entry.waiters.values {
                waiter.resume(throwing: CancellationError())
            }
        }
        inFlightRaw.removeAll()
        let fm = FileManager.default
        for dir in [thumbsDirectory, blobsDirectory, openDirectory] {
            try? fm.removeItem(at: dir)
            try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        }
    }

    private nonisolated static func variantKey(_ key: String, _ maxPixelSize: CGFloat, topOnly: Bool) -> String {
        "\(key)#\(Int(maxPixelSize))\(topOnly ? "top" : "")"
    }

    /// Synchronous same-frame memory lookup for UIKit chat cells (which decode `topOnly`) without hopping to the actor
    /// executor.
    public nonisolated func cachedImage(for key: String, maxPixelSize: CGFloat) -> UIImage? {
        memoryCache.object(forKey: Self.variantKey(key, maxPixelSize, topOnly: true))?.image
    }

    /// Holds the tapped thumbnail outside the evictable NSCache during full-screen viewer hero transitions.
    public nonisolated func pin(_ image: UIImage, for key: String) {
        pinnedEntry.withLock { $0 = PinnedEntry(key: key, image: image) }
    }

    /// Releases any pinned transition thumbnail (called on viewer dismiss and memory warnings).
    public nonisolated func clearPinned() {
        pinnedEntry.withLock { $0 = nil }
    }

    /// Returns any decoded thumbnail already in RAM for `cacheKey` (used as an instant preview while full-res loads); a
    /// tall picture's is its top.
    public nonisolated func anyCachedImage(for cacheKey: String) -> UIImage? {
        if let pinned = pinnedEntry.withLock({ $0 }), pinned.key == cacheKey {
            return pinned.image
        }
        let keyVariants = cacheKey.hasPrefix("file:") ? ["\(cacheKey)#thumb", cacheKey] : [cacheKey]
        for variant in keyVariants {
            for size in [1200, 960, 640] {
                if let decoded = memoryCache.object(forKey: Self.variantKey(variant, CGFloat(size), topOnly: true)) {
                    return decoded.image
                }
            }
        }
        return nil
    }

    /// Disk location for an immutable thumbnail (`thumbs/<id>.thumb2`). Kept ones never expire, so the name changes with
    /// how the host makes them (2: a tall picture's is sized by its width).
    public nonisolated func thumbDiskURL(for id: String) -> URL {
        thumbsDirectory.appendingPathComponent("\(id).thumb2")
    }

    /// Disk location for an immutable full blob (`blobs/<id><ext>`).
    public nonisolated func blobDiskURL(for id: String, ext: String = "") -> URL {
        let cleanExt = ext.isEmpty ? "" : (ext.hasPrefix(".") ? ext : ".\(ext)")
        return blobsDirectory.appendingPathComponent("\(id)\(cleanExt)")
    }

    /// Returns an existing non-empty cached blob URL (matching `blobs/<id><ext>`), touching mtime if stale.
    public nonisolated func existingBlobURL(for id: String, ext: String = "") -> URL? {
        let url = blobDiskURL(for: id, ext: ext)
        guard let values = try? url.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey]),
            (values.fileSize ?? 0) > 0
        else {
            return nil
        }
        if let mtime = values.contentModificationDate, Date().timeIntervalSince(mtime) > 3600 {
            try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: url.path)
        }
        return url
    }

    /// Prepares a QuickLook-friendly URL at `open/<id>/<sanitizedDisplayName>` using APFS zero-copy hardlink
    /// (falling back to copy across volumes) so QLPreviewController sees the original filename and UTI.
    public nonisolated func prepareQuickLookURL(blobURL: URL, id: String, displayName: String) throws -> URL {
        let fm = FileManager.default
        let safeName = Self.sanitizeDisplayName(displayName)
        let dir = openDirectory.appendingPathComponent(id, isDirectory: true)
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let target = dir.appendingPathComponent(safeName)
        if fm.fileExists(atPath: target.path) {
            try? fm.removeItem(at: target)
        }
        do {
            try fm.linkItem(at: blobURL, to: target)
        } catch {
            try fm.copyItem(at: blobURL, to: target)
        }
        return target
    }

    /// Allocates a temporary destination URL under `open/live-<hash>/<sanitizedDisplayName>` for live `/v1/fs` downloads.
    public nonisolated func liveOpenURL(for path: String, displayName: String) throws -> URL {
        let fm = FileManager.default
        let digest = SHA256.hash(data: Data(path.utf8)).prefix(12).map { String(format: "%02x", $0) }.joined()
        let safeName = Self.sanitizeDisplayName(displayName)
        let dir = openDirectory.appendingPathComponent("live-\(digest)", isDirectory: true)
        try fm.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent(safeName)
    }

    public nonisolated static func sanitizeDisplayName(_ raw: String) -> String {
        let base = URL(fileURLWithPath: raw).lastPathComponent
        let cleaned = base.replacingOccurrences(of: #"[/\\\x00-\x1f]"#, with: "_", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if cleaned.isEmpty || cleaned == "." || cleaned == ".." {
            return "file"
        }
        guard cleaned.count > 120 else { return cleaned }
        let ext = (cleaned as NSString).pathExtension
        if !ext.isEmpty && ext.count <= 20 {
            let stem = (cleaned as NSString).deletingPathExtension
            let maxStem = max(1, 120 - ext.count - 1)
            return "\(String(stem.prefix(maxStem))).\(ext)"
        }
        return String(cleaned.prefix(120))
    }

    /// Loads an image by cache key (`file:<id>#thumb`, `file:<id>`, or `fs:<path>`), downsampled off-actor to
    /// `maxPixelSize` (`decodedLongSide`).
    public func image(
        for key: String,
        maxPixelSize: CGFloat = 640,
        topOnly: Bool = false,
        persistOnDisk: Bool = true,
        fetcher: @escaping @Sendable (String) async throws -> Data
    ) async throws -> UIImage {
        try await decoded(
            for: key, maxPixelSize: maxPixelSize, topOnly: topOnly, persistOnDisk: persistOnDisk, fetcher: fetcher
        ).image
    }

    /// As `image`, with the size of the whole picture. `topOnly` is for a small box: a tall picture is cut to the square
    /// at its top, sharp and small in memory.
    public func decoded(
        for key: String,
        maxPixelSize: CGFloat = 640,
        topOnly: Bool = false,
        persistOnDisk: Bool = true,
        fetcher: @escaping @Sendable (String) async throws -> Data
    ) async throws -> DecodedImage {
        let variantKey = Self.variantKey(key, maxPixelSize, topOnly: topOnly)
        if let cached = memoryCache.object(forKey: variantKey) {
            return cached
        }

        let fileURL = persistOnDisk ? diskURL(for: key) : nil
        if let fileURL,
            let fromDisk = await Task.detached(
                priority: .userInitiated,
                operation: { () -> DecodedImage? in
                    guard
                        let values = try? fileURL.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey]),
                        (values.fileSize ?? 0) > 0
                    else { return nil }
                    if let mtime = values.contentModificationDate, Date().timeIntervalSince(mtime) > 3600 {
                        try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: fileURL.path)
                    }
                    return Self.decode(at: fileURL, maxPixelSize: maxPixelSize, topOnly: topOnly)
                }
            ).value
        {
            memoryCache.setObject(fromDisk, forKey: variantKey)
            return fromDisk
        }

        let rawData = try await loadRawData(for: key, fileURL: fileURL, fetcher: fetcher)
        let decoded = await Task.detached(priority: .userInitiated) {
            Self.decode(from: rawData, maxPixelSize: maxPixelSize, topOnly: topOnly)
        }.value

        guard let decoded else {
            throw TransportError.disconnected
        }

        memoryCache.setObject(decoded, forKey: variantKey)
        return decoded
    }

    /// Downsamples & JPEG-encodes a picked photo off `@MainActor` (capped at 2048px to prevent 48MP Jetsam OOM; a long
    /// screenshot keeps its width, or its text could not be read).
    public nonisolated static func preparePhotoForUpload(
        rawData: Data,
        index: Int
    ) async -> PreparedPhotoUpload? {
        await Task.detached(priority: .userInitiated) {
            let preview = decode(from: rawData, maxPixelSize: 240, topOnly: true)?.image
            let timestamp = Int(Date().timeIntervalSince1970)
            if let downsampled = decode(from: rawData, maxPixelSize: 2048, topOnly: false)?.image,
                let jpeg = downsampled.jpegData(compressionQuality: 0.85)
            {
                return PreparedPhotoUpload(
                    data: jpeg,
                    mimeType: "image/jpeg",
                    fileName: "photo-\(timestamp)-\(index).jpg",
                    previewImage: preview
                )
            }
            return nil
        }.value
    }

    /// Downsamples a captured `UIImage` (baking EXIF orientation into pixels) and encodes it once as JPEG off `@MainActor`.
    public nonisolated static func preparePhotoForUpload(
        image: UIImage,
        index: Int
    ) async -> PreparedPhotoUpload? {
        await Task.detached(priority: .userInitiated) {
            let timestamp = Int(Date().timeIntervalSince1970)
            let normalized = renderScaledImage(image, maxPixelSize: 2048, opaque: true)
            guard let jpeg = normalized.jpegData(compressionQuality: 0.85) else {
                return nil
            }
            let preview = renderScaledImage(normalized, maxPixelSize: 240, opaque: true)
            return PreparedPhotoUpload(
                data: jpeg,
                mimeType: "image/jpeg",
                fileName: "photo-\(timestamp)-\(index).jpg",
                previewImage: preview
            )
        }.value
    }

    private nonisolated static func renderScaledImage(_ image: UIImage, maxPixelSize: CGFloat, opaque: Bool) -> UIImage
    {
        let pixelWidth = image.size.width * image.scale
        let pixelHeight = image.size.height * image.scale
        let longest = max(pixelWidth, pixelHeight)
        guard pixelWidth > 0, pixelHeight > 0 else { return image }

        let needsResize = longest > maxPixelSize
        let needsOrientationBake = image.imageOrientation != .up
        guard needsResize || needsOrientationBake else { return image }

        let ratio = needsResize ? (maxPixelSize / longest) : 1.0
        let targetSize = CGSize(
            width: max(1, (pixelWidth * ratio).rounded()),
            height: max(1, (pixelHeight * ratio).rounded())
        )
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = opaque
        let renderer = UIGraphicsImageRenderer(size: targetSize, format: format)
        return renderer.image { _ in
            image.draw(in: CGRect(origin: .zero, size: targetSize))
        }
    }

    private func loadRawData(
        for key: String,
        fileURL: URL?,
        fetcher: @escaping @Sendable (String) async throws -> Data
    ) async throws -> Data {
        try Task.checkCancellation()
        if let fileURL,
            let onDisk = await Task.detached(
                priority: .utility,
                operation: {
                    guard let data = try? Data(contentsOf: fileURL, options: .mappedIfSafe), !data.isEmpty else {
                        return nil as Data?
                    }
                    try? FileManager.default.setAttributes([.modificationDate: Date()], ofItemAtPath: fileURL.path)
                    return data
                }
            ).value
        {
            return onDisk
        }
        try Task.checkCancellation()

        let entryId: UInt64
        if let existing = inFlightRaw[key] {
            entryId = existing.id
        } else {
            nextInFlightId &+= 1
            let createdId = nextInFlightId
            let task = Task<Data, Error> {
                try await fetcher(key)
            }
            inFlightRaw[key] = InFlightRaw(id: createdId, task: task)
            entryId = createdId
            Task { [weak self] in
                let result = await task.result
                await self?.finishInFlightRaw(key: key, entryId: createdId, fileURL: fileURL, result: result)
            }
        }

        let waiterId = UUID()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                if Task.isCancelled {
                    if let current = inFlightRaw[key], current.id == entryId, current.waiters.isEmpty {
                        inFlightRaw.removeValue(forKey: key)
                        current.task.cancel()
                    }
                    continuation.resume(throwing: CancellationError())
                    return
                }
                if var current = inFlightRaw[key], current.id == entryId {
                    current.waiters[waiterId] = continuation
                    inFlightRaw[key] = current
                } else {
                    Task {
                        if let fileURL, let cached = try? Data(contentsOf: fileURL, options: .mappedIfSafe),
                            !cached.isEmpty
                        {
                            continuation.resume(returning: cached)
                        } else {
                            continuation.resume(throwing: CancellationError())
                        }
                    }
                }
            }
        } onCancel: {
            Task { [weak self] in
                await self?.cancelRawWaiter(key: key, entryId: entryId, waiterId: waiterId)
            }
        }
    }

    private func cancelRawWaiter(key: String, entryId: UInt64, waiterId: UUID) {
        guard var current = inFlightRaw[key], current.id == entryId,
            let continuation = current.waiters.removeValue(forKey: waiterId)
        else { return }
        if current.waiters.isEmpty {
            inFlightRaw.removeValue(forKey: key)
            current.task.cancel()
        } else {
            inFlightRaw[key] = current
        }
        continuation.resume(throwing: CancellationError())
    }

    private func finishInFlightRaw(key: String, entryId: UInt64, fileURL: URL?, result: Result<Data, Error>) {
        guard let current = inFlightRaw[key], current.id == entryId else { return }
        inFlightRaw.removeValue(forKey: key)
        switch result {
        case .success(let data):
            for continuation in current.waiters.values {
                continuation.resume(returning: data)
            }
            guard let fileURL else { return }
            writesSincePrune += 1
            writtenBytesSincePrune += data.count
            let shouldPrune = !isPruningDisk && (writesSincePrune >= 12 || writtenBytesSincePrune >= 4 * 1024 * 1024)
            if shouldPrune {
                isPruningDisk = true
                writesSincePrune = 0
                writtenBytesSincePrune = 0
            }
            let thumbs = thumbsDirectory
            let blobs = blobsDirectory
            let open = openDirectory
            Task.detached(priority: .utility) { [weak self] in
                try? data.write(to: fileURL, options: .atomic)
                if shouldPrune {
                    Self.pruneDiskIfNeeded(thumbs: thumbs, blobs: blobs, open: open)
                    await self?.finishDiskPrune()
                }
            }
        case .failure(let error):
            for continuation in current.waiters.values {
                continuation.resume(throwing: error)
            }
        }
    }

    private func finishDiskPrune() {
        isPruningDisk = false
    }

    public func noteBlobWritten(bytes: Int) {
        writesSincePrune += 1
        writtenBytesSincePrune += bytes
        guard !isPruningDisk && (writesSincePrune >= 12 || writtenBytesSincePrune >= 8 * 1024 * 1024) else { return }
        isPruningDisk = true
        writesSincePrune = 0
        writtenBytesSincePrune = 0
        let thumbs = thumbsDirectory
        let blobs = blobsDirectory
        let open = openDirectory
        Task.detached(priority: .utility) { [weak self] in
            Self.pruneDiskIfNeeded(thumbs: thumbs, blobs: blobs, open: open)
            await self?.finishDiskPrune()
        }
    }

    /// The longest side to decode a `size` picture to. `maxPixelSize` is for one of an ordinary shape; a tall one is read
    /// by its width, so it keeps that many pixels across, within what a layer can hold and a sane amount of memory.
    nonisolated static func decodedLongSide(of size: CGSize, maxPixelSize: CGFloat) -> CGFloat {
        guard size.width > 0, FilePreviewRules.isTall(aspect: size.width / size.height) else { return maxPixelSize }
        let maxSide: CGFloat = 16_384
        let maxPixels: CGFloat = 12_000_000
        let ratio = size.height / size.width
        let across = min(size.width, maxPixelSize, maxSide / ratio, (maxPixels / ratio).squareRoot())
        return max(1, (across * ratio).rounded(.down))
    }

    nonisolated static func decode(at url: URL, maxPixelSize: CGFloat, topOnly: Bool) -> DecodedImage? {
        let options = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithURL(url as CFURL, options), !isTooLarge(source) else { return nil }
        return decode(source, maxPixelSize: maxPixelSize, topOnly: topOnly)
            ?? UIImage(contentsOfFile: url.path).map { DecodedImage(image: $0, fullSize: $0.size) }
    }

    nonisolated static func decode(from data: Data, maxPixelSize: CGFloat, topOnly: Bool) -> DecodedImage? {
        let options = [kCGImageSourceShouldCache: false] as CFDictionary
        let source = CGImageSourceCreateWithData(data as CFData, options)
        if let source, isTooLarge(source) { return nil }
        return source.flatMap { decode($0, maxPixelSize: maxPixelSize, topOnly: topOnly) }
            ?? UIImage(data: data).map { DecodedImage(image: $0, fullSize: $0.size) }
    }

    /// Whether making even a small picture of this one takes more memory than the app may have. A JPEG or HEIC is read at
    /// a smaller size or in tiles, however large; the other formats are decoded whole first.
    private nonisolated static func isTooLarge(_ source: CGImageSource) -> Bool {
        let type = (CGImageSourceGetType(source) as String?).flatMap { UTType($0) }
        if type == .jpeg || type == .heic { return false }
        return uprightSize(of: source).map(FilePreviewRules.isOversized) ?? false
    }

    private nonisolated static func decode(
        _ source: CGImageSource, maxPixelSize: CGFloat, topOnly: Bool
    ) -> DecodedImage? {
        let fullSize = uprightSize(of: source)
        let longSide = fullSize.map { decodedLongSide(of: $0, maxPixelSize: maxPixelSize) } ?? maxPixelSize
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: Int(longSide),
        ]
        let cgImage =
            CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
            ?? CGImageSourceCreateImageAtIndex(source, 0, [kCGImageSourceShouldCacheImmediately: true] as CFDictionary)
        guard let cgImage else { return nil }
        let size = fullSize ?? CGSize(width: cgImage.width, height: cgImage.height)
        let isTall = FilePreviewRules.isTall(aspect: size.width / size.height)
        let image = topOnly && isTall ? topSquare(of: cgImage) : UIImage(cgImage: cgImage)
        return DecodedImage(image: image, fullSize: size)
    }

    /// The picture's size as it is shown, turned as its EXIF orientation says; read without decoding it.
    private nonisolated static func uprightSize(of source: CGImageSource) -> CGSize? {
        guard let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
            let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue, width > 0,
            let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue, height > 0
        else { return nil }
        let orientation = (properties[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1
        return orientation >= 5 ? CGSize(width: height, height: width) : CGSize(width: width, height: height)
    }

    /// Drawn anew, so the rest of the picture is not kept in memory with it.
    private nonisolated static func topSquare(of cgImage: CGImage) -> UIImage {
        let side = min(cgImage.width, cgImage.height)
        guard let top = cgImage.cropping(to: CGRect(x: 0, y: 0, width: side, height: side)) else {
            return UIImage(cgImage: cgImage)
        }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let size = CGSize(width: side, height: side)
        return UIGraphicsImageRenderer(size: size, format: format).image { _ in
            UIImage(cgImage: top).draw(in: CGRect(origin: .zero, size: size))
        }
    }

    private nonisolated func diskURL(for key: String) -> URL {
        if key.hasPrefix("file:") {
            let rest = String(key.dropFirst("file:".count))
            if rest.hasSuffix("#thumb") {
                let id = String(rest.dropLast("#thumb".count))
                if GookoURI.isValidFileId(id) {
                    return thumbDiskURL(for: id)
                }
            } else if GookoURI.isValidFileId(rest) {
                return blobDiskURL(for: rest)
            }
        }
        let digest = SHA256.hash(data: Data(key.utf8))
        let name = digest.map { String(format: "%02x", $0) }.joined()
        return thumbsDirectory.appendingPathComponent(name)
    }

    /// What was written or used this recently may be on screen or on its way to another app: a file larger than the whole
    /// limit is kept that long too. Longer than it takes for a use to be noted (`existingBlobURL`).
    private static let inUseSeconds: TimeInterval = 2 * 3600

    nonisolated static func pruneDiskIfNeeded(
        thumbs: URL, blobs: URL, open: URL, maxDiskBytes: Int = FileCache.maxDiskBytes
    ) {
        let fm = FileManager.default
        let keys: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey]
        var entries: [(url: URL, companion: URL?, size: Int, date: Date)] = []
        var totalBytes = 0
        for (directory, isBlobs) in [(thumbs, false), (blobs, true)] {
            guard let urls = try? fm.contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(keys)) else {
                continue
            }
            for url in urls {
                guard let values = try? url.resourceValues(forKeys: keys) else { continue }
                let size = values.fileSize ?? 0
                let date = values.contentModificationDate ?? .distantPast
                let companion: URL? =
                    isBlobs
                    ? open.appendingPathComponent(url.deletingPathExtension().lastPathComponent, isDirectory: true)
                    : nil
                entries.append((url, companion, size, date))
                totalBytes += size
            }
        }
        // Also count and evict live `/v1/fs` downloads under `open/live-*` so they stay within the 100 MiB cap.
        if let openDirs = try? fm.contentsOfDirectory(at: open, includingPropertiesForKeys: nil) {
            for dir in openDirs where dir.lastPathComponent.hasPrefix("live-") {
                guard let files = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: Array(keys)) else {
                    continue
                }
                var dirSize = 0
                var dirDate = Date.distantPast
                for file in files {
                    if let values = try? file.resourceValues(forKeys: keys) {
                        dirSize += values.fileSize ?? 0
                        if let mtime = values.contentModificationDate, mtime > dirDate { dirDate = mtime }
                    }
                }
                entries.append((dir, nil, dirSize, dirDate))
                totalBytes += dirSize
            }
        }
        guard totalBytes > maxDiskBytes else { return }
        let inUse = Date().addingTimeInterval(-inUseSeconds)
        for entry in entries.sorted(by: { $0.date < $1.date }) where entry.date < inUse {
            try? fm.removeItem(at: entry.url)
            if let companion = entry.companion {
                try? fm.removeItem(at: companion)
            }
            totalBytes -= entry.size
            if totalBytes <= maxDiskBytes * 4 / 5 {
                break
            }
        }
    }
}
