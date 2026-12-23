import Foundation

/// Which mark goes beside a link: `src/shared/link-icons.json`, the table the server and the desktop app read, shipped
/// in the app (`project.yml`). Its fields are described in `src/shared/link-icons.ts`; `test/fixtures/link-icons.json`
/// holds the cases both run.
enum LinkIconRules {
    private struct Table: Decodable, Sendable {
        struct Site: Decodable, Sendable {
            let icon: String
            var hosts: [String]?
            var domains: [String]?
            var labels: [String]?
            var pathStarts: [String]?
            var pathContains: [String]?
            var pathMatches: String?
            var download: Bool?
        }

        var files: [String: [String]] = [:]
        var downloads: [String] = []
        var nameParams: [String] = []
        var sites: [Site] = []
    }

    private static let table: Table = {
        guard let url = Bundle.main.url(forResource: "link-icons", withExtension: "json"),
            let data = try? Data(contentsOf: url),
            let table = try? JSONDecoder().decode(Table.self, from: data)
        else {
            assertionFailure("link-icons.json is missing from the app or unreadable")
            return Table()
        }
        return table
    }()

    /// The extensions of the documents a link may lead to, each with its mark.
    private static let documentIcons: [String: ChatLinkIcon] = {
        var icons: [String: ChatLinkIcon] = [:]
        for kind in table.downloads {
            for ext in table.files[kind] ?? [] { icons[ext] = ChatLinkIcon(rawValue: kind) }
        }
        return icons
    }()

    static func icon(for url: URL) -> ChatLinkIcon? {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
            let host = url.host?.lowercased(), !host.isEmpty,
            let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
        else { return nil }
        let path = parts.percentEncodedPath.lowercased()
        guard let site = table.sites.first(where: { fits($0, host: host, path: path) }) else {
            return documentIcon(parts)
        }
        return (site.download == true ? documentIcon(parts) : nil) ?? ChatLinkIcon(rawValue: site.icon)
    }

    private static func fits(_ site: Table.Site, host: String, path: String) -> Bool {
        let anyHost = site.hosts == nil && site.domains == nil && site.labels == nil
        let hostFits =
            anyHost || site.hosts?.contains(host) == true
            || site.domains?.contains { host == $0 || host.hasSuffix(".\($0)") } == true
            || site.labels?.contains { ".\(host)".contains(".\($0).") } == true
        guard hostFits else { return false }
        let anyPath = site.pathStarts == nil && site.pathContains == nil && site.pathMatches == nil
        return anyPath || site.pathStarts?.contains { path.hasPrefix($0) } == true
            || site.pathContains?.contains { path.contains($0) } == true
            || site.pathMatches.map { path.range(of: $0, options: .regularExpression) != nil } == true
    }

    /// The mark of the document a link downloads, by its path or a query parameter that names the file.
    private static func documentIcon(_ parts: URLComponents) -> ChatLinkIcon? {
        let query = parts.queryItems ?? []
        let named = table.nameParams.map { param in query.first { $0.name == param }?.value }
        for name in [parts.percentEncodedPath] + named.compactMap({ $0 }) {
            if let ext = fileExtension(name), let icon = documentIcons[ext] { return icon }
        }
        return nil
    }

    private static func fileExtension(_ pathOrName: String) -> String? {
        let path = pathOrName.prefix { $0 != "?" && $0 != "#" }
        let last = path.split(separator: "/", omittingEmptySubsequences: false).last ?? ""
        let name = last.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        // A leading dot is a hidden file's, not an extension's.
        guard let dot = name.lastIndex(of: "."), dot != name.startIndex else { return nil }
        return String(name[name.index(after: dot)...])
    }
}
