import Foundation

/// A name from elsewhere (the server, another app) as the name of a file here: no folder, no control characters, and
/// short enough for the file system, which counts bytes (a Chinese character is three). The extension stays.
enum SafeFileName {
    static func of(_ raw: String) -> String {
        let base = (raw as NSString).lastPathComponent
        let cleaned = base.replacingOccurrences(of: #"[/\\\x00-\x1f]"#, with: "_", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if ["", ".", ".."].contains(cleaned) { return "file" }
        guard cleaned.utf8.count > 240 else { return cleaned }
        let ext = (cleaned as NSString).pathExtension
        let suffix = ext.isEmpty || ext.utf8.count > 60 ? "" : ".\(ext)"
        var stem = suffix.isEmpty ? cleaned : (cleaned as NSString).deletingPathExtension
        while stem.utf8.count + suffix.utf8.count > 240 { stem.removeLast() }
        return stem + suffix
    }
}
