import Foundation
import ModelIO

struct ScanDimensions: Sendable {
    let width: Double
    let height: Double
    let depth: Double

    static func load(from url: URL) throws -> ScanDimensions {
        let bounds = MDLAsset(url: url).boundingBox
        let size = bounds.maxBounds - bounds.minBounds
        let dimensions = [Double(size.x), Double(size.y), Double(size.z)]
        guard dimensions.allSatisfy({ $0.isFinite && $0 > 0 }) else {
            throw ScanDimensionsError.invalidBounds
        }
        return ScanDimensions(width: dimensions[0], height: dimensions[1], depth: dimensions[2])
    }
}

private enum ScanDimensionsError: LocalizedError {
    case invalidBounds

    var errorDescription: String? {
        "The model has no measurable 3D bounds."
    }
}
