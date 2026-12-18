import Foundation
import Observation
import Synchronization

/// User-facing language preference, matching Desktop (`auto` follows iOS system language).
public enum AppLanguageSetting: String, CaseIterable, Identifiable, Sendable {
    case auto
    case zhHans = "zh-Hans"
    case en

    public var id: String { rawValue }

    /// Native display label in the picker: Chinese and English stay in their own scripts so anyone can switch back.
    public var displayName: String {
        switch self {
        case .auto: L10n.t("settings.language.auto")
        case .zhHans: "简体中文"
        case .en: "English"
        }
    }
}

/// Concrete language currently active in the UI and formatters.
public enum ResolvedLanguage: String, Sendable, Equatable {
    case zhHans = "zh-Hans"
    case en

    public var locale: Locale {
        Locale(identifier: rawValue)
    }

    public static func fromSystem(preferredLanguages: [String] = Locale.preferredLanguages) -> ResolvedLanguage {
        for raw in preferredLanguages {
            let tag = raw.lowercased()
            if tag.hasPrefix("zh") { return .zhHans }
            if tag.hasPrefix("en") { return .en }
        }
        return .en
    }
}

/// Thread-safe localization runtime backed by standard Apple `.lproj/Localizable.strings` bundles.
/// Supports instant in-app switching across SwiftUI views, UIKit controllers, and background actors.
public enum L10n {
    @TaskLocal private static var taskLanguageOverride: ResolvedLanguage?
    private static let languageState = Mutex<ResolvedLanguage>(initialResolvedLanguage())

    private static let zhBundle: Bundle = loadBundle(code: "zh-Hans")
    private static let enBundle: Bundle = loadBundle(code: "en")

    private static func initialResolvedLanguage() -> ResolvedLanguage {
        let raw = UserDefaults.standard.string(forKey: AppLanguage.defaultsKey) ?? AppLanguageSetting.auto.rawValue
        let setting = AppLanguageSetting(rawValue: raw) ?? .auto
        switch setting {
        case .auto: return .fromSystem()
        case .zhHans: return .zhHans
        case .en: return .en
        }
    }

    private static func loadBundle(code: String) -> Bundle {
        for candidate in [Bundle.main, Bundle(for: AppLanguage.self)] {
            if let path = candidate.path(forResource: code, ofType: "lproj"),
                let bundle = Bundle(path: path)
            {
                return bundle
            }
        }
        #if DEBUG
        assertionFailure("Missing \(code).lproj bundle")
        #endif
        return Bundle.main
    }

    static func bundle(for language: ResolvedLanguage) -> Bundle {
        switch language {
        case .zhHans: zhBundle
        case .en: enBundle
        }
    }

    public static var currentLanguage: ResolvedLanguage {
        trackIfMainThread()
        return taskLanguageOverride ?? languageState.withLock { $0 }
    }

    public static var currentLocale: Locale {
        currentLanguage.locale
    }

    static func setResolvedLanguage(_ language: ResolvedLanguage) {
        languageState.withLock { $0 = language }
    }

    /// Runs `body` under a task-local language override so parallel unit tests never race on global state.
    public static func withLanguage<T>(_ language: ResolvedLanguage, _ body: () throws -> T) rethrows -> T {
        try $taskLanguageOverride.withValue(language, operation: body)
    }

    public static func withLanguage<T>(_ language: ResolvedLanguage, _ body: () async throws -> T) async rethrows -> T {
        try await $taskLanguageOverride.withValue(language, operation: body)
    }

    /// Registers SwiftUI `@Observable` tracking whenever called from `View.body` on the main thread,
    /// so every view calling `L10n.t(...)` updates instantly in-place without tearing down NavigationStacks.
    private static func trackIfMainThread() {
        guard taskLanguageOverride == nil else { return }
        if Thread.isMainThread {
            MainActor.assumeIsolated {
                _ = AppLanguage.shared.resolved
            }
        }
    }

    private static func lookup(_ key: String, language lang: ResolvedLanguage) -> String {
        let missing = "\u{0}"
        let value = bundle(for: lang).localizedString(forKey: key, value: missing, table: "Localizable")
        if value != missing { return value }
        if lang != .en {
            let fallback = enBundle.localizedString(forKey: key, value: missing, table: "Localizable")
            if fallback != missing { return fallback }
        }
        #if DEBUG
        assertionFailure("Missing localization key: \(key)")
        #endif
        return key
    }

    public static func t(_ key: String) -> String {
        lookup(key, language: currentLanguage)
    }

    public static func t(_ key: String, _ args: CVarArg...) -> String {
        let lang = currentLanguage
        let template = lookup(key, language: lang)
        return String(format: template, locale: lang.locale, arguments: args)
    }

    /// Selects `<key>.one` when `count == 1` and `<key>.other` otherwise, then formats with `count` (plus optional extra args).
    public static func plural(_ key: String, count: Int, _ extraArgs: CVarArg...) -> String {
        let lang = currentLanguage
        let suffix = count == 1 ? ".one" : ".other"
        let template = lookup(key + suffix, language: lang)
        let args: [CVarArg] = [count] + extraArgs
        return String(format: template, locale: lang.locale, arguments: args)
    }
}

/// Observable main-actor language preference store shared by SwiftUI and UIKit.
@MainActor
@Observable
public final class AppLanguage {
    public nonisolated static let defaultsKey = "gooko.language"
    public static let shared = AppLanguage(syncGlobal: true)

    public var setting: AppLanguageSetting {
        didSet {
            guard setting != oldValue else { return }
            defaults.set(setting.rawValue, forKey: Self.defaultsKey)
            applyResolved()
        }
    }

    public private(set) var resolved: ResolvedLanguage
    public var locale: Locale { resolved.locale }

    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let syncGlobal: Bool
    @ObservationIgnored private nonisolated(unsafe) var localeObserver: (any NSObjectProtocol)?

    public init(defaults: UserDefaults = .standard, syncGlobal: Bool = false) {
        self.defaults = defaults
        self.syncGlobal = syncGlobal
        let stored = defaults.string(forKey: Self.defaultsKey).flatMap(AppLanguageSetting.init(rawValue:)) ?? .auto
        self.setting = stored
        let initial = Self.resolve(stored)
        self.resolved = initial
        if syncGlobal {
            L10n.setResolvedLanguage(initial)
        }

        localeObserver = NotificationCenter.default.addObserver(
            forName: NSLocale.currentLocaleDidChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.handleSystemLocaleChange()
            }
        }
    }

    deinit {
        if let localeObserver {
            NotificationCenter.default.removeObserver(localeObserver)
        }
    }

    public nonisolated static func resolve(
        _ setting: AppLanguageSetting, preferredLanguages: [String] = Locale.preferredLanguages
    ) -> ResolvedLanguage {
        switch setting {
        case .auto: .fromSystem(preferredLanguages: preferredLanguages)
        case .zhHans: .zhHans
        case .en: .en
        }
    }

    private func handleSystemLocaleChange() {
        guard setting == .auto else { return }
        applyResolved()
    }

    private func applyResolved() {
        let next = Self.resolve(setting)
        if syncGlobal {
            L10n.setResolvedLanguage(next)
        }
        if resolved != next {
            resolved = next
        }
    }
}
