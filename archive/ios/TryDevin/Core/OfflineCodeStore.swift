import Foundation

struct OfflineCodeSnapshot: Codable, Equatable, Sendable {
    let savedAt: Date
    let userId: String
    let codes: [MyCodeItem]
}

/// Persists claimed credit codes on device so attendees can access them even
/// with spotty conference/hackathon Wi-Fi (matching `components/OfflineCodes.tsx`).
final class OfflineCodeStore: Sendable {
    private let fileURL: URL

    init(directory: URL? = nil) {
        let base = directory ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
        let folder = base.appendingPathComponent("TryDevin", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        self.fileURL = folder.appendingPathComponent("offline_codes_v1.json")
    }

    func save(codes: [MyCodeItem], forUserId userId: String) {
        let snapshot = OfflineCodeSnapshot(savedAt: Date(), userId: userId, codes: codes)
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        guard let data = try? encoder.encode(snapshot) else { return }
        try? data.write(to: fileURL, options: .atomic)
    }

    func load(forUserId userId: String) -> OfflineCodeSnapshot? {
        guard let data = try? Data(contentsOf: fileURL) else { return nil }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        guard let snapshot = try? decoder.decode(OfflineCodeSnapshot.self, from: data),
              snapshot.userId == userId else {
            return nil
        }
        return snapshot
    }

    func clear() {
        try? FileManager.default.removeItem(at: fileURL)
    }
}
