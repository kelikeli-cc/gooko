import Foundation
import Testing
@testable import Gooko

@Suite("Video attachments")
struct VideoAttachmentTests {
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
            switch await VideoAttachment.prepare(directory) {
            case .failure(let error):
                #expect(error.localizedDescription == "不支持直接上传文件夹")
            case .success(let prepared):
                try? FileManager.default.removeItem(at: prepared.file)
                Issue.record("Prepared a folder as a video file")
            }
        }
        await L10n.withLanguage(.en) {
            switch await VideoAttachment.prepare(directory) {
            case .failure(let error):
                #expect(error.localizedDescription == "Folders can’t be uploaded directly")
            case .success(let prepared):
                try? FileManager.default.removeItem(at: prepared.file)
                Issue.record("Prepared a folder as a video file")
            }
        }
    }
}
