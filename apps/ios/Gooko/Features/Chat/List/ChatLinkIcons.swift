import CoreGraphics
import CoreText
import Foundation
import SwiftUI
import UIKit

/// Recognized brand and downloadable-document inline icons for Markdown links (matches Desktop `linkIcons.ts`).
/// Rendered directly into Core Text bitmaps via `CTRunDelegate` + `CGPath`, so they stay crisp off the main thread.
enum ChatLinkIcon: String, CaseIterable, Sendable {
    case github
    case gitlab
    case jira
    case confluence
    case linear
    case figma
    case notion
    case slack
    case discord
    case googleDrive
    case gmail
    case youtube
    case x
    case dropbox
    case airtable
    case trello
    case stripe
    case supabase
    case vercel
    case feishu
    case spreadsheet
    case pdf
    case document
    case slides
    case archive

    private static let spreadsheetExts: Set<String> = ["xlsx", "xls", "xlsm", "xlsb", "csv", "tsv", "numbers", "ods"]
    private static let pdfExts: Set<String> = ["pdf"]
    private static let documentExts: Set<String> = ["docx", "doc", "rtf", "pages", "odt"]
    private static let slidesExts: Set<String> = ["pptx", "ppt", "key", "odp"]
    private static let archiveExts: Set<String> = ["zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar", "dmg", "pkg"]
    private static let jiraBrowseRegex = try! NSRegularExpression(
        pattern: #"/browse/[A-Z][A-Z0-9_]+-\d+"#, options: [.caseInsensitive])

    static func match(url: URL) -> ChatLinkIcon? {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return nil }
        guard let host = url.host?.lowercased(), !host.isEmpty else { return nil }
        let path = url.path.lowercased()

        // GitHub: keep Octocat for repo/PR/code links; allow release/raw artifact downloads to show file icons.
        if host == "raw.githubusercontent.com" {
            return matchDownloadExtension(url: url) ?? .github
        }
        if matchesDomain(host, "github.com") {
            if path.contains("/releases/download/") {
                return matchDownloadExtension(url: url) ?? .github
            }
            return .github
        }

        // GitLab (cloud and self-hosted `gitlab.*`)
        if matchesDomain(host, "gitlab.com") || host.hasPrefix("gitlab.") || host.contains(".gitlab.") {
            return .gitlab
        }

        // Atlassian Cloud: Confluence (`/wiki/...`) vs Jira (default).
        if matchesDomain(host, "atlassian.net") {
            if path.hasPrefix("/wiki") || path.hasPrefix("/display/") { return .confluence }
            return .jira
        }

        // Self-hosted Confluence & Jira patterns.
        if host.hasPrefix("confluence.") || host.contains(".confluence.")
            || path.hasPrefix("/wiki/spaces/") || path.contains("/pages/viewpage.action")
        {
            return .confluence
        }
        let rawPath = url.path
        if host.hasPrefix("jira.") || host.contains(".jira.")
            || jiraBrowseRegex.firstMatch(in: rawPath, range: NSRange(rawPath.startIndex..., in: rawPath)) != nil
        {
            return .jira
        }

        // Google Workspace
        if host == "docs.google.com" {
            if path.hasPrefix("/spreadsheets") { return .spreadsheet }
            if path.hasPrefix("/presentation") { return .slides }
            if path.hasPrefix("/document") { return .document }
            return .googleDrive
        }
        if host == "sheets.google.com" { return .spreadsheet }
        if host == "slides.google.com" { return .slides }
        if host == "drive.google.com" { return .googleDrive }
        if host == "mail.google.com" { return .gmail }

        // Feishu / Lark
        if matchesDomain(host, "feishu.cn") || matchesDomain(host, "larksuite.com")
            || matchesDomain(host, "larkoffice.com")
        {
            if path.hasPrefix("/sheets") || path.hasPrefix("/base") { return .spreadsheet }
            if path.hasPrefix("/slides") { return .slides }
            if path.hasPrefix("/docx") || path.hasPrefix("/docs") { return .document }
            return .feishu
        }

        // Known SaaS & developer platforms
        if matchesDomain(host, "linear.app") { return .linear }
        if matchesDomain(host, "figma.com") { return .figma }
        if matchesDomain(host, "notion.so") || matchesDomain(host, "notion.site") { return .notion }
        if matchesDomain(host, "slack.com") { return .slack }
        if matchesDomain(host, "discord.com") || matchesDomain(host, "discord.gg") { return .discord }
        if matchesDomain(host, "youtube.com") || host == "youtu.be" { return .youtube }
        if matchesDomain(host, "x.com") || matchesDomain(host, "twitter.com") { return .x }
        if matchesDomain(host, "dropbox.com") { return .dropbox }
        if matchesDomain(host, "airtable.com") { return .airtable }
        if matchesDomain(host, "trello.com") { return .trello }
        if matchesDomain(host, "stripe.com") { return .stripe }
        if matchesDomain(host, "supabase.com") { return .supabase }
        if matchesDomain(host, "vercel.com") || matchesDomain(host, "vercel.app") { return .vercel }

        return matchDownloadExtension(url: url)
    }

    private static func matchesDomain(_ host: String, _ domain: String) -> Bool {
        host == domain || host.hasSuffix(".\(domain)")
    }

    private static func matchDownloadExtension(url: URL) -> ChatLinkIcon? {
        var candidates: [String] = [url.path]
        if let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
            let items = components.queryItems
        {
            for item in items where ["filename", "file", "name", "download"].contains(item.name.lowercased()) {
                if let value = item.value, !value.isEmpty { candidates.append(value) }
            }
        }
        for candidate in candidates {
            guard let ext = extractExtension(candidate) else { continue }
            if spreadsheetExts.contains(ext) { return .spreadsheet }
            if pdfExts.contains(ext) { return .pdf }
            if documentExts.contains(ext) { return .document }
            if slidesExts.contains(ext) { return .slides }
            if archiveExts.contains(ext) { return .archive }
        }
        return nil
    }

    private static func extractExtension(_ value: String) -> String? {
        let base = (value as NSString).lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !base.isEmpty else { return nil }
        if base.hasPrefix("."), !base.dropFirst().contains(".") { return nil }
        let ext = (base as NSString).pathExtension.lowercased()
        return ext.isEmpty ? nil : ext
    }

    // MARK: - Sizing & Core Text Attachment

    static let trailingGap: CGFloat = 4

    static func glyphSize(for font: UIFont) -> CGFloat {
        round(font.pointSize * 0.88 * 2) / 2
    }

    /// Creates a `\u{FFFC}\u{2060}` (object replacement + word joiner) inline prefix that reserves exact icon space
    /// without allowing Core Text to orphan the icon at the end of a line.
    static func attachment(
        _ icon: ChatLinkIcon,
        font: UIFont,
        url: URL,
        color: CGColor,
        paragraphStyle: NSParagraphStyle? = nil,
        darkSurface: Bool = false
    ) -> NSAttributedString {
        let side = glyphSize(for: font)
        let tenths = max(10, Int(round(side * 10)))
        var callbacks = CTRunDelegateCallbacks(
            version: kCTRunDelegateVersion1,
            dealloc: { _ in },
            getAscent: { refCon in
                CGFloat(Int(bitPattern: refCon)) / 10.0 * 0.82
            },
            getDescent: { refCon in
                CGFloat(Int(bitPattern: refCon)) / 10.0 * 0.18
            },
            getWidth: { refCon in
                CGFloat(Int(bitPattern: refCon)) / 10.0 + ChatLinkIcon.trailingGap
            }
        )
        let refCon = UnsafeMutableRawPointer(bitPattern: tenths)
        var iconAttrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .link: url,
            .ctForegroundColor: color,
            .foregroundColor: UIColor(cgColor: color),
            .gookoLinkIcon: icon,
        ]
        if let delegate = CTRunDelegateCreate(&callbacks, refCon) {
            iconAttrs[NSAttributedString.Key(kCTRunDelegateAttributeName as String)] = delegate
        }
        if darkSurface {
            iconAttrs[.gookoDarkSurface] = true
        }
        if let paragraphStyle {
            iconAttrs[.paragraphStyle] = paragraphStyle
        }
        let result = NSMutableAttributedString(string: "\u{FFFC}", attributes: iconAttrs)
        var joinerAttrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .link: url,
            .ctForegroundColor: color,
            .foregroundColor: UIColor(cgColor: color),
        ]
        if let paragraphStyle {
            joinerAttrs[.paragraphStyle] = paragraphStyle
        }
        result.append(NSAttributedString(string: "\u{2060}", attributes: joinerAttrs))
        return result
    }

    // MARK: - Brand Colors & Vector Paths (24x24 viewBox)

    func color(isDark: Bool, fallback: CGColor) -> CGColor {
        guard let hex = isDark ? darkHex : lightHex else { return fallback }
        return Self.cgColor(hex: hex)
    }

    private var lightHex: UInt32? {
        switch self {
        case .github, .notion, .x, .vercel: nil
        case .gitlab: 0xE24329
        case .jira, .confluence, .dropbox, .trello, .feishu: 0x0052CC
        case .linear, .stripe: 0x5E6AD2
        case .figma: 0xF24E1E
        case .slack: 0x611F69
        case .discord: 0x5865F2
        case .googleDrive: 0x1FA463
        case .gmail, .youtube, .pdf: 0xD92D20
        case .airtable: 0x0EA5E9
        case .supabase, .spreadsheet: 0x1D8348
        case .document: 0x2563EB
        case .slides: 0xD96B16
        case .archive: 0xB45309
        }
    }

    private var darkHex: UInt32? {
        switch self {
        case .github, .notion, .x, .vercel: nil
        case .gitlab: 0xFC6D26
        case .jira, .confluence, .dropbox, .trello, .feishu: 0x4C9AFF
        case .linear, .stripe: 0x818CF8
        case .figma: 0xFF6B47
        case .slack: 0xE05288
        case .discord: 0x7B85FF
        case .googleDrive: 0x34D399
        case .gmail, .youtube, .pdf: 0xFF6961
        case .airtable: 0x38BDF8
        case .supabase, .spreadsheet: 0x34C759
        case .document: 0x60A5FA
        case .slides: 0xFB923C
        case .archive: 0xFBBF24
        }
    }

    private static func cgColor(hex: UInt32) -> CGColor {
        let r = CGFloat((hex >> 16) & 0xFF) / 255.0
        let g = CGFloat((hex >> 8) & 0xFF) / 255.0
        let b = CGFloat(hex & 0xFF) / 255.0
        return CGColor(colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!, components: [r, g, b, 1])!
    }

    var svgPathData: String {
        switch self {
        case .github:
            "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"
        case .gitlab:
            "M4.844.904a1.007 1.007 0 0 0-.955.692l-2.53 7.783c0 .007-.005.012-.007.02L.07 13.335a1.437 1.437 0 0 0 .522 1.607l11.072 8.045a.566.566 0 0 0 .67-.004l11.074-8.04a1.436 1.436 0 0 0 .522-1.61l-1.26-3.867a.547.547 0 0 0-.031-.104l-2.526-7.775a1.004 1.004 0 0 0-.957-.684.987.987 0 0 0-.949.69l-2.406 7.408H8.203l-2.41-7.408a.987.987 0 0 0-.949-.69z"
        case .jira:
            "M11.571 11.513H0a5.218 5.218 0 0 0 5.232 5.215h2.13v2.057A5.215 5.215 0 0 0 12.575 24V12.518a1.005 1.005 0 0 0-1.005-1.005zm5.723-5.756H5.736a5.215 5.215 0 0 0 5.215 5.214h2.129v2.058a5.218 5.218 0 0 0 5.215 5.214V6.758a1.001 1.001 0 0 0-1.001-1.001zM23.013 0H11.455a5.215 5.215 0 0 0 5.215 5.215h2.129v2.057A5.215 5.215 0 0 0 24 12.483V1.005A1.001 1.001 0 0 0 23.013 0Z"
        case .confluence:
            "M.87 18.257c-.248.382-.53.875-.763 1.245a.764.764 0 0 0 .255 1.04l4.965 3.054a.764.764 0 0 0 1.058-.26c.199-.332.454-.763.733-1.221 1.967-3.247 3.945-2.853 7.508-1.146l4.957 2.337a.764.764 0 0 0 1.028-.382l2.364-5.346a.764.764 0 0 0-.382-1 599.851 599.851 0 0 1-4.965-2.361C10.911 10.97 5.224 13.047.87 18.257ZM23.13 5.743c.248-.382.53-.875.763-1.245a.764.764 0 0 0-.255-1.04L18.673.404a.764.764 0 0 0-1.058.26c-.199.332-.454.763-.733 1.221-1.967 3.247-3.945 2.853-7.508 1.146L4.417.694a.764.764 0 0 0-1.028.382L1.025 6.422a.764.764 0 0 0 .382 1c1.724.815 3.344 1.579 4.965 2.361 4.316 2.078 10.003 0 14.358-5.24Z"
        case .linear:
            "M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z"
        case .figma:
            "M15.852 8.981h-4.588V0h4.588c2.476 0 4.49 2.014 4.49 4.49s-2.014 4.491-4.49 4.491zM12.735 7.51h3.117c1.665 0 3.019-1.355 3.019-3.019s-1.355-3.019-3.019-3.019h-3.117V7.51zm0 1.471H8.148c-2.476 0-4.49-2.014-4.49-4.49S5.672 0 8.148 0h4.588v8.981zm-4.587-7.51c-1.665 0-3.019 1.355-3.019 3.019s1.354 3.02 3.019 3.02h3.117V1.471H8.148zm4.587 15.019H8.148c-2.476 0-4.49-2.014-4.49-4.49s2.014-4.49 4.49-4.49h4.588v8.98zM8.148 8.981c-1.665 0-3.019 1.355-3.019 3.019s1.355 3.019 3.019 3.019h3.117V8.981H8.148zM8.172 24c-2.489 0-4.515-2.014-4.515-4.49s2.014-4.49 4.49-4.49h4.588v4.441c0 2.503-2.047 4.539-4.563 4.539zm-.024-7.51a3.023 3.023 0 0 0-3.019 3.019c0 1.665 1.365 3.019 3.044 3.019 1.705 0 3.093-1.376 3.093-3.068v-2.97H8.148zm7.704 0h-.098c-2.476 0-4.49-2.014-4.49-4.49s2.014-4.49 4.49-4.49h.098c2.476 0 4.49 2.014 4.49 4.49s-2.014 4.49-4.49 4.49zm-.097-7.509c-1.665 0-3.019 1.355-3.019 3.019s1.355 3.019 3.019 3.019h.098c1.665 0 3.019-1.355 3.019-3.019s-1.355-3.019-3.019-3.019h-.098z"
        case .notion:
            "M4.459 4.208c.746.606 1.026.56 2.428.466l13.215-.793c.28 0 .047-.28-.046-.326L17.86 1.968c-.42-.326-.981-.7-2.055-.607L3.01 2.295c-.466.046-.56.28-.374.466zm.793 3.08v13.904c0 .747.373 1.027 1.214.98l14.523-.84c.841-.046.935-.56.935-1.167V6.354c0-.606-.233-.933-.748-.887l-15.177.887c-.56.047-.747.327-.747.933zm14.337.745c.093.42 0 .84-.42.888l-.7.14v10.264c-.608.327-1.168.514-1.635.514-.748 0-.935-.234-1.495-.933l-4.577-7.186v6.952L12.21 19s0 .84-1.168.84l-3.222.186c-.093-.186 0-.653.327-.746l.84-.233V9.854L7.822 9.76c-.094-.42.14-1.026.793-1.073l3.456-.233 4.764 7.279v-6.44l-1.215-.139c-.093-.514.28-.887.747-.933zM1.936 1.035l13.31-.98c1.634-.14 2.055-.047 3.082.7l4.249 2.986c.7.513.934.653.934 1.213v16.378c0 1.026-.373 1.634-1.68 1.726l-15.458.934c-.98.047-1.448-.093-1.962-.747l-3.129-4.06c-.56-.747-.793-1.306-.793-1.96V2.667c0-.839.374-1.54 1.447-1.632z"
        case .slack:
            "M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zM6.313 15.165a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313zM8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zM8.834 6.313a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312zM18.956 8.834a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zM17.688 8.834a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312zM15.165 18.956a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zM15.165 17.688a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z"
        case .discord:
            "M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z"
        case .googleDrive:
            "M12.01 1.485c-2.082 0-3.754.02-3.743.047.01.02 1.708 3.001 3.774 6.62l3.76 6.574h3.76c2.081 0 3.753-.02 3.742-.047-.005-.02-1.708-3.001-3.775-6.62l-3.76-6.574zm-4.76 1.73a789.828 789.861 0 0 0-3.63 6.319L0 15.868l1.89 3.298 1.885 3.297 3.62-6.335 3.618-6.33-1.88-3.287C8.1 4.704 7.255 3.22 7.25 3.214zm2.259 12.653-.203.348c-.114.198-.96 1.672-1.88 3.287a423.93 423.948 0 0 1-1.698 2.97c-.01.026 3.24.042 7.222.042h7.244l1.796-3.157c.992-1.734 1.85-3.23 1.906-3.323l.104-.167h-7.249z"
        case .gmail:
            "M24 5.457v13.909c0 .904-.732 1.636-1.636 1.636h-3.819V11.73L12 16.64l-6.545-4.91v9.273H1.636A1.636 1.636 0 0 1 0 19.366V5.457c0-2.023 2.309-3.178 3.927-1.964L5.455 4.64 12 9.548l6.545-4.91 1.528-1.145C21.69 2.28 24 3.434 24 5.457z"
        case .youtube:
            "M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"
        case .x:
            "M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"
        case .dropbox:
            "M6 1.807L0 5.629l6 3.822 6.001-3.822L6 1.807zM18 1.807l-6 3.822 6 3.822 6-3.822-6-3.822zM0 13.274l6 3.822 6.001-3.822L6 9.452l-6 3.822zM18 9.452l-6 3.822 6 3.822 6-3.822-6-3.822zM6 18.371l6.001 3.822 6-3.822-6-3.822L6 18.371z"
        case .airtable:
            "M11.992 1.966c-.434 0-.87.086-1.28.257L1.779 5.917c-.503.208-.49.908.012 1.116l8.982 3.558a3.266 3.266 0 0 0 2.454 0l8.982-3.558c.503-.196.503-.908.012-1.116l-8.957-3.694a3.255 3.255 0 0 0-1.272-.257zM23.4 8.056a.589.589 0 0 0-.222.045l-10.012 3.877a.612.612 0 0 0-.38.564v8.896a.6.6 0 0 0 .821.552L23.62 18.1a.583.583 0 0 0 .38-.551V8.653a.6.6 0 0 0-.6-.596zM.676 8.095a.644.644 0 0 0-.48.19C.086 8.396 0 8.53 0 8.69v8.355c0 .442.515.737.908.54l6.27-3.006.307-.147 2.969-1.436c.466-.22.43-.908-.061-1.092L.883 8.138a.57.57 0 0 0-.207-.044z"
        case .trello:
            "M21.147 0H2.853A2.86 2.86 0 000 2.853v18.294A2.86 2.86 0 002.853 24h18.294A2.86 2.86 0 0024 21.147V2.853A2.86 2.86 0 0021.147 0zM10.34 17.287a.953.953 0 01-.953.953h-4a.954.954 0 01-.954-.953V5.38a.953.953 0 01.954-.953h4a.954.954 0 01.953.953zm9.233-5.467a.944.944 0 01-.953.947h-4a.947.947 0 01-.953-.947V5.38a.953.953 0 01.953-.953h4a.954.954 0 01.953.953z"
        case .stripe:
            "M13.976 9.15c-2.172-.806-3.356-1.426-3.356-2.409 0-.831.683-1.305 1.901-1.305 2.227 0 4.515.858 6.09 1.631l.89-5.494C18.252.975 15.697 0 12.165 0 9.667 0 7.589.654 6.104 1.872 4.56 3.147 3.757 4.992 3.757 7.218c0 4.039 2.467 5.76 6.476 7.219 2.585.92 3.445 1.574 3.445 2.583 0 .98-.84 1.545-2.354 1.545-1.875 0-4.965-.921-6.99-2.109l-.9 5.555C5.175 22.99 8.385 24 11.714 24c2.641 0 4.843-.624 6.328-1.813 1.664-1.305 2.525-3.236 2.525-5.732 0-4.128-2.524-5.851-6.594-7.305h.003z"
        case .supabase:
            "M11.9 1.036c-.015-.986-1.26-1.41-1.874-.637L.764 12.05C-.33 13.427.65 15.455 2.409 15.455h9.579l.113 7.51c.014.985 1.259 1.408 1.873.636l9.262-11.653c1.093-1.375.113-3.403-1.645-3.403h-9.642z"
        case .vercel:
            "M24 22.525H0l12-21.05 12 21.05z"
        case .feishu:
            "M2.5 4.2l11.2 4.6c1.5.6 2.5 2 2.5 3.6v2.1L2.5 9.2V4.2zm4.8 7.5l14.2 5.9-7.4 3.6c-1.7.8-3.8.5-5.2-.8L2.5 14.5l4.8-2.8z"
        case .spreadsheet:
            "M5 3h14a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3zm-.5 2.5V11H11V5.5H4.5zm8.5 0V11h6.5V5.5H13zM4.5 13v5.5H11V13H4.5zm8.5 0v5.5h6.5V13H13z"
        case .pdf:
            "M6 2h8.5L20 7.5V13H4V4a2 2 0 0 1 2-2zm8 2v4h4l-4-4zM4 15h16v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-5z"
        case .document:
            "M6 2h8.5L20 7.5V20a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm8 2v4h4l-4-4zM7.5 11.5v1.8h9v-1.8h-9zm0 3.5v1.8h9V15h-9zm0 3.5v1.8h6v-1.8h-6z"
        case .slides:
            "M3.5 3.5h17A1.5 1.5 0 0 1 22 5v10.5a1.5 1.5 0 0 1-1.5 1.5H13v2.5h3.5a1 1 0 1 1 0 2h-9a1 1 0 1 1 0-2H11V17H3.5A1.5 1.5 0 0 1 2 15.5V5a1.5 1.5 0 0 1 1.5-1.5zm6 3.5v6.5l5.5-3.25L9.5 7z"
        case .archive:
            "M3 3.5h18a1.5 1.5 0 0 1 1.5 1.5v2.5A1.5 1.5 0 0 1 21 9H3A1.5 1.5 0 0 1 1.5 7.5V5A1.5 1.5 0 0 1 3 3.5zm.5 7h17V19a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-8.5zM9 13.5v2h6v-2H9z"
        }
    }

    private struct ImmutablePath: @unchecked Sendable {
        let path: CGPath
    }

    /// Cached immutable `CGPath` on a 24x24 coordinate grid (built once per icon, thread-safe).
    private static let pathCache: [ChatLinkIcon: ImmutablePath] = {
        var out: [ChatLinkIcon: ImmutablePath] = [:]
        for icon in ChatLinkIcon.allCases {
            out[icon] = ImmutablePath(path: SVGPathParser.parse(icon.svgPathData))
        }
        return out
    }()

    var cgPath: CGPath {
        Self.pathCache[self]?.path ?? CGMutablePath()
    }

    static func fromServerKind(_ raw: String?) -> ChatLinkIcon? {
        guard let raw else { return nil }
        switch raw {
        case "doc": return .document
        case "sheet": return .spreadsheet
        case "slide": return .slides
        default: return ChatLinkIcon(rawValue: raw)
        }
    }

    func draw(in ctx: CGContext, rect: CGRect, color: CGColor) {
        guard rect.width > 0.5, rect.height > 0.5 else { return }
        ctx.saveGState()
        ctx.translateBy(x: rect.minX, y: rect.minY)
        ctx.scaleBy(x: rect.width / 24.0, y: rect.height / 24.0)
        ctx.setFillColor(color)
        ctx.addPath(cgPath)
        ctx.fillPath(using: .winding)
        ctx.restoreGState()
    }
}

/// Crisp vector SwiftUI view rendering any `ChatLinkIcon` (shared with inline CoreText markdown icons).
struct ChatLinkBrandView: View {
    let icon: ChatLinkIcon
    var size: CGFloat = 18
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        Canvas { context, canvasSize in
            let isDark = colorScheme == .dark
            let fallback = (isDark ? UIColor.white : UIColor.label).cgColor
            let cgColor = icon.color(isDark: isDark, fallback: fallback)
            context.withCGContext { cgCtx in
                icon.draw(in: cgCtx, rect: CGRect(origin: .zero, size: canvasSize), color: cgColor)
            }
        }
        .frame(width: size, height: size)
    }
}

/// Minimal SVG path `d` parser (supports M/L/H/V/C/S/Q/T/A/Z, relative commands, and compact arc flags).
enum SVGPathParser {
    static func parse(_ data: String) -> CGPath {
        let bytes = Array(data.utf8)
        let count = bytes.count
        var i = 0
        let path = CGMutablePath()

        var current = CGPoint.zero
        var subpathStart = CGPoint.zero
        var lastCubicControl: CGPoint?
        var lastQuadControl: CGPoint?
        var command: UInt8 = 0

        func skipSeparators() {
            while i < count {
                let c = bytes[i]
                if c == 0x20 || c == 0x09 || c == 0x0A || c == 0x0D || c == 0x2C {  // space, tab, LF, CR, comma
                    i += 1
                } else {
                    break
                }
            }
        }

        func isCommand(_ c: UInt8) -> Bool {
            (c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A)
        }

        func hasNumberAhead() -> Bool {
            skipSeparators()
            guard i < count else { return false }
            let c = bytes[i]
            return (c >= 0x30 && c <= 0x39) || c == 0x2D || c == 0x2B || c == 0x2E
        }

        func readNumber() -> CGFloat? {
            skipSeparators()
            guard i < count else { return nil }
            let start = i
            if bytes[i] == 0x2D || bytes[i] == 0x2B { i += 1 }
            var sawDigit = false
            while i < count, bytes[i] >= 0x30 && bytes[i] <= 0x39 {
                sawDigit = true
                i += 1
            }
            if i < count, bytes[i] == 0x2E {
                i += 1
                while i < count, bytes[i] >= 0x30 && bytes[i] <= 0x39 {
                    sawDigit = true
                    i += 1
                }
            }
            guard sawDigit else {
                i = start
                return nil
            }
            if i < count, bytes[i] == 0x65 || bytes[i] == 0x45 {  // e/E exponent
                let expStart = i
                i += 1
                if i < count, bytes[i] == 0x2D || bytes[i] == 0x2B { i += 1 }
                var expDigits = false
                while i < count, bytes[i] >= 0x30 && bytes[i] <= 0x39 {
                    expDigits = true
                    i += 1
                }
                if !expDigits { i = expStart }
            }
            let slice = String(decoding: bytes[start..<i], as: UTF8.self)
            guard let val = Double(slice) else { return nil }
            return CGFloat(val)
        }

        /// SVG arc flags are single '0'/'1' bits that may appear back-to-back without whitespace (e.g. `00-.955`).
        func readFlag() -> Bool? {
            skipSeparators()
            guard i < count else { return nil }
            let c = bytes[i]
            if c == 0x30 {
                i += 1
                return false
            }
            if c == 0x31 {
                i += 1
                return true
            }
            return nil
        }

        while true {
            skipSeparators()
            guard i < count else { break }
            if isCommand(bytes[i]) {
                command = bytes[i]
                i += 1
            } else if command == 0 {
                break
            }

            switch command {
            case 0x4D, 0x6D:  // M, m
                let relative = command == 0x6D
                var first = true
                while hasNumberAhead() {
                    guard let x = readNumber(), let y = readNumber() else { break }
                    let pt = relative ? CGPoint(x: current.x + x, y: current.y + y) : CGPoint(x: x, y: y)
                    if first {
                        path.move(to: pt)
                        subpathStart = pt
                        first = false
                        command = relative ? 0x6C : 0x4C  // subsequent pairs are implicit L/l
                    } else {
                        path.addLine(to: pt)
                    }
                    current = pt
                    lastCubicControl = nil
                    lastQuadControl = nil
                }

            case 0x4C, 0x6C:  // L, l
                let relative = command == 0x6C
                while hasNumberAhead() {
                    guard let x = readNumber(), let y = readNumber() else { break }
                    let pt = relative ? CGPoint(x: current.x + x, y: current.y + y) : CGPoint(x: x, y: y)
                    path.addLine(to: pt)
                    current = pt
                    lastCubicControl = nil
                    lastQuadControl = nil
                }

            case 0x48, 0x68:  // H, h
                let relative = command == 0x68
                while hasNumberAhead() {
                    guard let x = readNumber() else { break }
                    let pt = CGPoint(x: relative ? current.x + x : x, y: current.y)
                    path.addLine(to: pt)
                    current = pt
                    lastCubicControl = nil
                    lastQuadControl = nil
                }

            case 0x56, 0x76:  // V, v
                let relative = command == 0x76
                while hasNumberAhead() {
                    guard let y = readNumber() else { break }
                    let pt = CGPoint(x: current.x, y: relative ? current.y + y : y)
                    path.addLine(to: pt)
                    current = pt
                    lastCubicControl = nil
                    lastQuadControl = nil
                }

            case 0x43, 0x63:  // C, c
                let relative = command == 0x63
                while hasNumberAhead() {
                    guard let x1 = readNumber(), let y1 = readNumber(),
                        let x2 = readNumber(), let y2 = readNumber(),
                        let x = readNumber(), let y = readNumber()
                    else { break }
                    let c1 = relative ? CGPoint(x: current.x + x1, y: current.y + y1) : CGPoint(x: x1, y: y1)
                    let c2 = relative ? CGPoint(x: current.x + x2, y: current.y + y2) : CGPoint(x: x2, y: y2)
                    let end = relative ? CGPoint(x: current.x + x, y: current.y + y) : CGPoint(x: x, y: y)
                    path.addCurve(to: end, control1: c1, control2: c2)
                    current = end
                    lastCubicControl = c2
                    lastQuadControl = nil
                }

            case 0x53, 0x73:  // S, s
                let relative = command == 0x73
                while hasNumberAhead() {
                    guard let x2 = readNumber(), let y2 = readNumber(),
                        let x = readNumber(), let y = readNumber()
                    else { break }
                    let c1: CGPoint
                    if let prev = lastCubicControl {
                        c1 = CGPoint(x: 2 * current.x - prev.x, y: 2 * current.y - prev.y)
                    } else {
                        c1 = current
                    }
                    let c2 = relative ? CGPoint(x: current.x + x2, y: current.y + y2) : CGPoint(x: x2, y: y2)
                    let end = relative ? CGPoint(x: current.x + x, y: current.y + y) : CGPoint(x: x, y: y)
                    path.addCurve(to: end, control1: c1, control2: c2)
                    current = end
                    lastCubicControl = c2
                    lastQuadControl = nil
                }

            case 0x51, 0x71:  // Q, q
                let relative = command == 0x71
                while hasNumberAhead() {
                    guard let x1 = readNumber(), let y1 = readNumber(),
                        let x = readNumber(), let y = readNumber()
                    else { break }
                    let c = relative ? CGPoint(x: current.x + x1, y: current.y + y1) : CGPoint(x: x1, y: y1)
                    let end = relative ? CGPoint(x: current.x + x, y: current.y + y) : CGPoint(x: x, y: y)
                    path.addQuadCurve(to: end, control: c)
                    current = end
                    lastQuadControl = c
                    lastCubicControl = nil
                }

            case 0x54, 0x74:  // T, t
                let relative = command == 0x74
                while hasNumberAhead() {
                    guard let x = readNumber(), let y = readNumber() else { break }
                    let c: CGPoint
                    if let prev = lastQuadControl {
                        c = CGPoint(x: 2 * current.x - prev.x, y: 2 * current.y - prev.y)
                    } else {
                        c = current
                    }
                    let end = relative ? CGPoint(x: current.x + x, y: current.y + y) : CGPoint(x: x, y: y)
                    path.addQuadCurve(to: end, control: c)
                    current = end
                    lastQuadControl = c
                    lastCubicControl = nil
                }

            case 0x41, 0x61:  // A, a
                let relative = command == 0x61
                while hasNumberAhead() {
                    guard let rx = readNumber(), let ry = readNumber(),
                        let rotation = readNumber(),
                        let largeArc = readFlag(), let sweep = readFlag(),
                        let x = readNumber(), let y = readNumber()
                    else { break }
                    let end = relative ? CGPoint(x: current.x + x, y: current.y + y) : CGPoint(x: x, y: y)
                    addSVGArc(
                        to: path, from: current, to: end, rx: rx, ry: ry, rotationDegrees: rotation, largeArc: largeArc,
                        sweep: sweep)
                    current = end
                    lastCubicControl = nil
                    lastQuadControl = nil
                }

            case 0x5A, 0x7A:  // Z, z
                path.closeSubpath()
                current = subpathStart
                lastCubicControl = nil
                lastQuadControl = nil
                command = 0

            default:
                command = 0
            }
        }
        return path.copy() ?? path
    }

    /// W3C SVG 1.1 Appendix F.6 endpoint-to-center elliptical arc conversion into cubic Bézier segments.
    private static func addSVGArc(
        to path: CGMutablePath,
        from p1: CGPoint,
        to p2: CGPoint,
        rx rawRx: CGFloat,
        ry rawRy: CGFloat,
        rotationDegrees: CGFloat,
        largeArc: Bool,
        sweep: Bool
    ) {
        if abs(p1.x - p2.x) < 1e-6 && abs(p1.y - p2.y) < 1e-6 { return }
        var rx = abs(rawRx)
        var ry = abs(rawRy)
        if rx < 1e-6 || ry < 1e-6 {
            path.addLine(to: p2)
            return
        }

        let phi = rotationDegrees * .pi / 180.0
        let cosPhi = cos(phi)
        let sinPhi = sin(phi)

        let dx2 = (p1.x - p2.x) / 2.0
        let dy2 = (p1.y - p2.y) / 2.0
        let x1p = cosPhi * dx2 + sinPhi * dy2
        let y1p = -sinPhi * dx2 + cosPhi * dy2

        // Scale radii up if the ellipse is too small to reach between p1 and p2.
        let lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
        if lambda > 1.0 {
            let root = sqrt(lambda)
            rx *= root
            ry *= root
        }

        let rx2 = rx * rx
        let ry2 = ry * ry
        let x1p2 = x1p * x1p
        let y1p2 = y1p * y1p

        let num = max(0, rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2)
        let den = rx2 * y1p2 + ry2 * x1p2
        let factor = den > 0 ? sqrt(num / den) * (largeArc == sweep ? -1.0 : 1.0) : 0
        let cxp = factor * (rx * y1p / ry)
        let cyp = factor * (-ry * x1p / rx)

        let cx = cosPhi * cxp - sinPhi * cyp + (p1.x + p2.x) / 2.0
        let cy = sinPhi * cxp + cosPhi * cyp + (p1.y + p2.y) / 2.0

        func angle(_ ux: CGFloat, _ uy: CGFloat, _ vx: CGFloat, _ vy: CGFloat) -> CGFloat {
            let dot = ux * vx + uy * vy
            let len = max(1e-12, sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy)))
            let clamped = max(-1.0, min(1.0, dot / len))
            let sign: CGFloat = (ux * vy - uy * vx) < 0 ? -1.0 : 1.0
            return sign * acos(clamped)
        }

        let ux = (x1p - cxp) / rx
        let uy = (y1p - cyp) / ry
        let vx = (-x1p - cxp) / rx
        let vy = (-y1p - cyp) / ry

        let startAngle = angle(1, 0, ux, uy)
        var deltaAngle = angle(ux, uy, vx, vy)
        if !sweep && deltaAngle > 0 {
            deltaAngle -= 2 * .pi
        } else if sweep && deltaAngle < 0 {
            deltaAngle += 2 * .pi
        }

        let segments = max(1, Int(ceil(abs(deltaAngle) / (.pi / 2.0))))
        let step = deltaAngle / CGFloat(segments)
        let alpha = (4.0 / 3.0) * tan(step / 4.0)

        func map(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(
                x: cx + cosPhi * (rx * x) - sinPhi * (ry * y),
                y: cy + sinPhi * (rx * x) + cosPhi * (ry * y)
            )
        }

        var t1 = startAngle
        for _ in 0..<segments {
            let t2 = t1 + step
            let c1x = cos(t1) - alpha * sin(t1)
            let c1y = sin(t1) + alpha * cos(t1)
            let c2x = cos(t2) + alpha * sin(t2)
            let c2y = sin(t2) - alpha * cos(t2)
            path.addCurve(
                to: map(cos(t2), sin(t2)),
                control1: map(c1x, c1y),
                control2: map(c2x, c2y)
            )
            t1 = t2
        }
    }
}
