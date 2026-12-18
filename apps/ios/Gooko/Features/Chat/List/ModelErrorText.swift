import Foundation

/// Maps server-classified `ModelErrorKind` values (`src/shared/model-error.ts`) to localized user-facing titles.
enum ModelErrorText {
    nonisolated static func title(for kind: ModelErrorKind) -> String {
        switch kind {
        case .quota: L10n.t("modelError.quota")
        case .contextLength: L10n.t("modelError.contextLength")
        case .rateLimit: L10n.t("modelError.rateLimit")
        case .overloaded: L10n.t("modelError.overloaded")
        case .auth: L10n.t("modelError.auth")
        case .timeout: L10n.t("modelError.timeout")
        case .network: L10n.t("modelError.network")
        case .server: L10n.t("modelError.server")
        case .rejected: L10n.t("modelError.rejected")
        }
    }

    nonisolated static func describe(kind: ModelErrorKind?, message: String) -> String {
        if let kind { return title(for: kind) }
        let trimmed = message.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? L10n.t("modelError.requestFailed") : trimmed
    }
}
