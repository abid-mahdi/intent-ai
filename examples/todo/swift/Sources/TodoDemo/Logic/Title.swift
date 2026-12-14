import Foundation

public enum Title {
    public static func clean(text: String) throws -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { throw TitleError.empty }
        return trimmed
    }
}
