import Foundation

/// One scan on disk: Documents/Scans/<folder>/{Images, Checkpoint, Models}
struct Scan: Identifiable, Hashable {
    let root: URL
    var id: URL { root }

    var name: String {
        root.lastPathComponent.components(separatedBy: "_").first ?? root.lastPathComponent
    }
    var date: Date {
        (try? root.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
    }
    var imagesFolder: URL { root.appendingPathComponent("Images", isDirectory: true) }
    var checkpointFolder: URL { root.appendingPathComponent("Checkpoint", isDirectory: true) }
    var modelsFolder: URL { root.appendingPathComponent("Models", isDirectory: true) }
    var usdzURL: URL { modelsFolder.appendingPathComponent("\(name).usdz") }
    var objURL: URL { modelsFolder.appendingPathComponent("\(name).obj") }

    var hasModel: Bool { FileManager.default.fileExists(atPath: usdzURL.path) }
    var hasObj: Bool { FileManager.default.fileExists(atPath: objURL.path) }
    var imageCount: Int {
        ((try? FileManager.default.contentsOfDirectory(atPath: imagesFolder.path)) ?? [])
            .filter { $0.lowercased().hasSuffix(".heic") }.count
    }
}

enum ScanStore {
    static var scansFolder: URL {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        return docs.appendingPathComponent("Scans", isDirectory: true)
    }

    static func newScan(named rawName: String) throws -> Scan {
        let cleaned = rawName
            .components(separatedBy: CharacterSet.alphanumerics.inverted)
            .filter { !$0.isEmpty }
            .joined(separator: "-")
        let name = cleaned.isEmpty ? "Head" : cleaned
        let stamp = DateFormatter.scanStamp.string(from: Date())
        let scan = Scan(root: scansFolder.appendingPathComponent("\(name)_\(stamp)", isDirectory: true))
        for folder in [scan.imagesFolder, scan.checkpointFolder, scan.modelsFolder] {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        }
        return scan
    }

    static func all() -> [Scan] {
        let fm = FileManager.default
        try? fm.createDirectory(at: scansFolder, withIntermediateDirectories: true)
        let urls = (try? fm.contentsOfDirectory(at: scansFolder,
                                                includingPropertiesForKeys: [.creationDateKey],
                                                options: [.skipsHiddenFiles])) ?? []
        return urls.map(Scan.init(root:)).sorted { $0.date > $1.date }
    }

    static func delete(_ scan: Scan) {
        try? FileManager.default.removeItem(at: scan.root)
    }
}

extension DateFormatter {
    static let scanStamp: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "yyyy-MM-dd-HHmm"
        return f
    }()
}
