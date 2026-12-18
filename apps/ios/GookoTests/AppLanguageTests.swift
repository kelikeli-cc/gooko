import Foundation
import Testing
@testable import Gooko

@Suite("iOS localization and language switching")
struct AppLanguageTests {
    private static func stringsURL(for lang: String) -> URL {
        URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .appendingPathComponent("../Gooko/Resources/\(lang).lproj/Localizable.strings")
    }

    private static func loadStrings(_ lang: String) throws -> [String: String] {
        let data = try Data(contentsOf: stringsURL(for: lang))
        let plist = try PropertyListSerialization.propertyList(from: data, format: nil)
        return try #require(plist as? [String: String], "Failed to parse \(lang).lproj/Localizable.strings")
    }

    private static func formatSpecifiers(in text: String) -> [String] {
        // Match `%%` and full printf flags/width/precision/length in a single pass so positional
        // reordering (`%2$lld %1$@`) passes while type-swapped `%@ %lld` vs `%lld %@` fails.
        let pattern =
            /%(?:%|(?:(\d+)\$)?([#0\- +]*(?:\d+|\*)?(?:\.(?:\d+|\*))?(?:hh|h|ll|l|q|L|z|t|j)?[@dDuUxXoOfeEgGcCsSp]))/
        var implicit = 0
        return text.matches(of: pattern).compactMap { match -> String? in
            guard let spec = match.output.2 else { return nil }
            let index: Int
            if let explicit = match.output.1, let parsed = Int(explicit) {
                index = parsed
            } else {
                implicit += 1
                index = implicit
            }
            return "\(index):\(spec)"
        }.sorted()
    }

    @Test("zh-Hans and en Localizable.strings have identical keys, matching format specifiers, and no middle-dot slop")
    func stringsParityAndHygiene() throws {
        let zh = try Self.loadStrings("zh-Hans")
        let en = try Self.loadStrings("en")

        let zhKeys = Set(zh.keys)
        let enKeys = Set(en.keys)
        #expect(
            zhKeys == enKeys,
            "Missing in en: \(zhKeys.subtracting(enKeys).sorted()); extra in en: \(enKeys.subtracting(zhKeys).sorted())"
        )
        #expect(zh.count > 200)

        for key in zhKeys.sorted() {
            let zhVal = try #require(zh[key])
            let enVal = try #require(en[key])
            #expect(!zhVal.isEmpty, "Empty zh-Hans value for \(key)")
            #expect(!enVal.isEmpty, "Empty en value for \(key)")
            #expect(!zhVal.contains("·"), "Avoid middle-dot slop in zh-Hans key \(key): \(zhVal)")
            #expect(!enVal.contains("·"), "Avoid middle-dot slop in en key \(key): \(enVal)")

            let zhSpecs = Self.formatSpecifiers(in: zhVal)
            let enSpecs = Self.formatSpecifiers(in: enVal)
            #expect(zhSpecs == enSpecs, "Format specifier mismatch for \(key): zh=\(zhSpecs), en=\(enSpecs)")

            if key.hasSuffix(".one") {
                let otherKey = String(key.dropLast(4)) + ".other"
                let otherVal = try #require(en[otherKey], "Missing matching .other key for \(key)")
                let otherSpecs = Self.formatSpecifiers(in: otherVal)
                #expect(
                    enSpecs == otherSpecs,
                    "Plural format specifier mismatch between \(key) (\(enSpecs)) and \(otherKey) (\(otherSpecs))")
            }
        }
    }

    @Test("Auto language follows the primary preferred system language")
    func autoResolution() {
        #expect(AppLanguage.resolve(.auto, preferredLanguages: ["zh-Hans-CN", "en-US"]) == .zhHans)
        #expect(AppLanguage.resolve(.auto, preferredLanguages: ["zh-Hant-TW"]) == .zhHans)
        #expect(AppLanguage.resolve(.auto, preferredLanguages: ["en-US", "zh-Hans-CN"]) == .en)
        #expect(AppLanguage.resolve(.auto, preferredLanguages: ["ja-JP", "zh-Hans-CN"]) == .zhHans)
        #expect(AppLanguage.resolve(.auto, preferredLanguages: ["ja-JP"]) == .en)
        #expect(AppLanguage.resolve(.auto, preferredLanguages: []) == .en)
        #expect(AppLanguage.resolve(.zhHans, preferredLanguages: ["en-US"]) == .zhHans)
        #expect(AppLanguage.resolve(.en, preferredLanguages: ["zh-Hans-CN"]) == .en)
    }

    @Test("AppLanguage persists preference and switches runtime copy between Chinese and English")
    @MainActor
    func runtimeSwitching() throws {
        let suiteName = "gooko.tests.lang.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defer {
            defaults.removePersistentDomain(forName: suiteName)
        }

        let manager = AppLanguage(defaults: defaults)
        #expect(manager.setting == .auto)

        manager.setting = .en
        #expect(manager.resolved == .en)
        #expect(defaults.string(forKey: AppLanguage.defaultsKey) == "en")
        L10n.withLanguage(manager.resolved) {
            #expect(L10n.t("settings.title") == "Settings")
            #expect(L10n.t("settings.section.connection") == "Connection")
            #expect(L10n.plural("process.usedTools", count: 1) == "Used 1 tool")
            #expect(L10n.plural("process.usedTools", count: 3) == "Used 3 tools")
            #expect(MessageParser.formatTurnDuration(75_000) == "1m 15s")
            #expect(
                ModelErrorText.describe(kind: .network, message: "Connection error.") == "Unable to reach model service"
            )
            #expect(
                ToolStepLabel(verb: .run, target: "pnpm test", activity: .test).text
                    == "Run pnpm test")
        }

        manager.setting = .zhHans
        #expect(manager.resolved == .zhHans)
        #expect(defaults.string(forKey: AppLanguage.defaultsKey) == "zh-Hans")
        L10n.withLanguage(manager.resolved) {
            #expect(L10n.t("settings.title") == "设置")
            #expect(L10n.t("settings.section.connection") == "当前连接")
            #expect(L10n.plural("process.usedTools", count: 3) == "使用了 3 个工具")
            #expect(MessageParser.formatTurnDuration(75_000) == "1 分 15 秒")
            #expect(ModelErrorText.describe(kind: .network, message: "Connection error.") == "连不上模型服务")
            #expect(
                ToolStepLabel(verb: .run, target: "pnpm test", activity: .test).text
                    == "运行 pnpm test")
        }

        // Reloading from the same UserDefaults restores the persisted choice.
        let reloaded = AppLanguage(defaults: defaults)
        #expect(reloaded.setting == .zhHans)
        #expect(reloaded.resolved == .zhHans)
    }

    @Test("syncGlobal writes resolved language through to L10n")
    @MainActor
    func syncGlobalWriteThrough() throws {
        let suiteName = "gooko.tests.lang.sync.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        let previous = L10n.currentLanguage
        defer {
            defaults.removePersistentDomain(forName: suiteName)
            L10n.setResolvedLanguage(previous)
        }
        let manager = AppLanguage(defaults: defaults, syncGlobal: true)
        manager.setting = .en
        #expect(L10n.currentLanguage == .en)
        manager.setting = .zhHans
        #expect(L10n.currentLanguage == .zhHans)
    }
}
