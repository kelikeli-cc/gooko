import Foundation

/// A table of `src/shared` that the server and the desktop app read too, shipped in the app as it is (`project.yml`).
enum SharedTable {
    /// `empty` stands in for a table that is missing or unreadable, which only a broken build has.
    static func load<Table: Decodable>(_ name: String, empty: Table) -> Table {
        guard let url = Bundle.main.url(forResource: name, withExtension: "json"),
            let data = try? Data(contentsOf: url),
            let table = try? JSONDecoder().decode(Table.self, from: data)
        else {
            assertionFailure("\(name).json is missing from the app or unreadable")
            return empty
        }
        return table
    }
}
