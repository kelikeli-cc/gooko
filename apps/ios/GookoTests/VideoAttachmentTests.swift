import Foundation
import Testing
@testable import Gooko

@Suite("Video attachments")
struct VideoAttachmentTests {
    @Test(
        "A video's length has hours only from one hour on, counted after rounding",
        arguments: [
            (725_000, "12:05"), (3_599_400, "59:59"), (3_599_600, "1:00:00"), (3_723_000, "1:02:03"),
        ])
    func lengthLabel(durationMs: Int, label: String) {
        let video = ChatVideoInfo(fileId: "f", mediaType: "video/mp4", durationMs: durationMs, name: "clip.mp4")
        #expect(video.lengthLabel == label)
    }

    @Test("A folder with a video extension cannot be prepared for upload")
    func rejectsDirectoryWithMovieExtension() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(
            "\(UUID().uuidString).mov", isDirectory: true
        )
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: directory) }
        try Data([1]).write(to: directory.appendingPathComponent("child"))

        #expect(VideoAttachment.isVideo(directory))
        await L10n.withLanguage(.zhHans) {
            switch await VideoAttachment.prepare(directory, maxBytes: .max) {
            case .failure(let error):
                #expect(error.localizedDescription == "不支持直接上传文件夹")
            case .success(let prepared):
                try? FileManager.default.removeItem(at: prepared.file)
                Issue.record("Prepared a folder as a video file")
            }
        }
        await L10n.withLanguage(.en) {
            switch await VideoAttachment.prepare(directory, maxBytes: .max) {
            case .failure(let error):
                #expect(error.localizedDescription == "Folders can’t be uploaded directly")
            case .success(let prepared):
                try? FileManager.default.removeItem(at: prepared.file)
                Issue.record("Prepared a folder as a video file")
            }
        }
    }

    @Test("A picked file is held to the server's limit, and one it takes is copied for the upload")
    func picksFilesWithinTheLimit() async throws {
        let picked = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).zip")
        try Data(count: 3 * 1024 * 1024).write(to: picked)
        defer { try? FileManager.default.removeItem(at: picked) }

        await L10n.withLanguage(.en) {
            switch await PickedFile.copy(picked, maxBytes: 2 * 1024 * 1024) {
            case .failure(let error):
                #expect(error.localizedDescription == "File exceeds the 2 MB limit")
            case .success(let copy):
                try? FileManager.default.removeItem(at: copy.file)
                Issue.record("Took a file over the limit")
            }
        }
        let copy = try await PickedFile.copy(picked, maxBytes: 3 * 1024 * 1024).get()
        defer { try? FileManager.default.removeItem(at: copy.file) }
        #expect(copy.size == 3 * 1024 * 1024)
        #expect(copy.file != picked)
    }
}
