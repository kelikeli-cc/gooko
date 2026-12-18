import CoreGraphics
import Testing
import UIKit
@testable import Gooko

@Suite("ChatEdgeBlurView progressive variable blur")
struct ChatEdgeBlurTests {
    private static func readAlphaBytes(of image: CGImage) -> [UInt8] {
        let height = image.height
        var rgba = [UInt8](repeating: 0, count: height * 4)
        let ctx = CGContext(
            data: &rgba,
            width: 1,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )!
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: 1, height: height))
        return (0..<height).map { rgba[$0 * 4 + 3] }
    }

    @Test("Top and bottom variable-blur masks ease monotonically from full blur at edge to clear inside canvas")
    func maskProfileIsMonotonicAndOriented() throws {
        let topMask = try #require(ChatEdgeBlurView.makeVariableBlurMask(edge: .top, height: 100, solidEnd: 40))
        let topAlphas = Self.readAlphaBytes(of: topMask)
        #expect(topAlphas.count == 100)
        #expect(topAlphas[0] == 255)
        #expect(topAlphas[40] == 255)
        #expect(topAlphas[70] > 80 && topAlphas[70] < 180)
        #expect(topAlphas[99] == 0)
        for i in 1..<topAlphas.count {
            #expect(topAlphas[i] <= topAlphas[i - 1])
        }

        let bottomMask = try #require(ChatEdgeBlurView.makeVariableBlurMask(edge: .bottom, height: 100, solidEnd: 40))
        let bottomAlphas = Self.readAlphaBytes(of: bottomMask)
        #expect(bottomAlphas[0] == 0)
        #expect(bottomAlphas[59] == 255)
        #expect(bottomAlphas[99] == 255)
        for i in 1..<bottomAlphas.count {
            #expect(bottomAlphas[i] >= bottomAlphas[i - 1])
        }
    }

    @Test("Installs Core Animation variableBlur on tint-stripped backdrop layer on iOS runtime")
    @MainActor
    func installsVariableBlurOnBackdrop() {
        let topView = ChatEdgeBlurView(edge: .top)
        topView.frame = CGRect(x: 0, y: 0, width: 390, height: 136)
        topView.fadeLength = 28
        topView.layoutIfNeeded()

        #expect(topView.isVariableBlurActive)
        #expect(!topView.isUserInteractionEnabled)

        let bottomView = ChatEdgeBlurView(edge: .bottom)
        bottomView.frame = CGRect(x: 0, y: 0, width: 390, height: 120)
        bottomView.fadeLength = 14
        bottomView.layoutIfNeeded()

        #expect(bottomView.isVariableBlurActive)
    }

    @Test("Floating date pill formats today, yesterday, same-year, and older dates")
    func floatingDatePillFormatting() {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 8 * 3600)!
        let now = cal.date(from: DateComponents(year: 2026, month: 12, day: 2, hour: 12))!
        let todayMs =
            cal.date(from: DateComponents(year: 2026, month: 12, day: 2, hour: 8))!.timeIntervalSince1970 * 1000
        let yesterdayMs =
            cal.date(from: DateComponents(year: 2026, month: 12, day: 1, hour: 21))!.timeIntervalSince1970 * 1000
        let earlierYearMs =
            cal.date(from: DateComponents(year: 2026, month: 5, day: 14, hour: 10))!.timeIntervalSince1970 * 1000
        let prevYearMs =
            cal.date(from: DateComponents(year: 2025, month: 11, day: 3, hour: 10))!.timeIntervalSince1970 * 1000
        let zh = Locale(identifier: "zh_Hans")

        #expect(
            ChatFloatingDatePill.label(for: todayMs, now: now, calendar: cal, locale: zh) == L10n.t("chat.date.today"))
        #expect(
            ChatFloatingDatePill.label(for: yesterdayMs, now: now, calendar: cal, locale: zh)
                == L10n.t("home.time.yesterday"))
        let sameYear = ChatFloatingDatePill.label(for: earlierYearMs, now: now, calendar: cal, locale: zh) ?? ""
        #expect(sameYear.contains("5") && sameYear.contains("14") && !sameYear.contains("2026"))
        let olderYear = ChatFloatingDatePill.label(for: prevYearMs, now: now, calendar: cal, locale: zh) ?? ""
        #expect(olderYear.contains("2025"))
        #expect(ChatFloatingDatePill.label(for: 0, now: now, calendar: cal, locale: zh) == nil)
    }

    @Test("StagedAttachment enables tap-to-retry only when failed with in-memory retry payload")
    func stagedAttachmentCanRetryFlag() {
        var item = StagedAttachment(name: "photo.jpg")
        #expect(!item.canRetry)
        item.error = "HTTP 500"
        #expect(!item.canRetry)
        item.retryData = Data([0xFF, 0xD8])
        item.retryMimeType = "image/jpeg"
        #expect(item.canRetry)
        item.error = nil
        #expect(!item.canRetry)
    }
}
