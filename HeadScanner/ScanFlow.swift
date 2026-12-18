import Foundation
import ModelIO
import Observation
import RealityKit
import SwiftUI

/// Drives one scan: guided LiDAR capture -> on-device reconstruction -> USDZ + OBJ.
@MainActor
@Observable
final class ScanFlow: Identifiable {
    enum Phase {
        case capturing
        case reconstructing
        case done
        case failed(String)
    }

    let scan: Scan
    var phase: Phase
    var captureState: ObjectCaptureSession.CaptureState = .initializing
    var scanPassComplete = false
    var passCount = 1
    var progress: Double = 0
    var session: ObjectCaptureSession?

    @ObservationIgnored private var tasks: [Task<Void, Never>] = []

    /// Start a fresh capture.
    init(newScan scan: Scan) {
        self.scan = scan
        self.phase = .capturing
        startCapture()
    }

    /// Rebuild a model from images already captured.
    init(rebuild scan: Scan) {
        self.scan = scan
        self.phase = .reconstructing
        Task { await reconstruct() }
    }

    // MARK: Capture

    private func startCapture() {
        let session = ObjectCaptureSession()
        var config = ObjectCaptureSession.Configuration()
        config.checkpointDirectory = scan.checkpointFolder
        config.isOverCaptureEnabled = false
        session.start(imagesDirectory: scan.imagesFolder, configuration: config)
        self.session = session

        tasks.append(Task { [weak self] in
            for await state in session.stateUpdates {
                guard let self else { return }
                self.captureState = state
                if case .completed = state {
                    self.session = nil   // free the camera + memory before reconstruction
                    self.phase = .reconstructing
                    await self.reconstruct()
                }
                if case .failed(let error) = state {
                    self.session = nil
                    self.phase = .failed(error.localizedDescription)
                }
            }
        })
        tasks.append(Task { [weak self] in
            for await done in session.userCompletedScanPassUpdates {
                self?.scanPassComplete = done
            }
        })
    }

    func confirmBox() { _ = session?.startDetecting() }
    func resetBox() { session?.resetDetection() }
    func startCapturing() { session?.startCapturing() }

    func anotherPass() {
        scanPassComplete = false
        passCount += 1
        session?.beginNewScanPass()
    }

    func finishCapture() { session?.finish() }

    func cancel() {
        session?.cancel()
        session = nil
        tasks.forEach { $0.cancel() }
    }

    // MARK: Reconstruction

    func reconstruct() async {
        UIApplication.shared.isIdleTimerDisabled = true
        defer { UIApplication.shared.isIdleTimerDisabled = false }
        progress = 0
        do {
            var config = PhotogrammetrySession.Configuration()
            config.checkpointDirectory = scan.checkpointFolder
            let photogrammetry = try PhotogrammetrySession(input: scan.imagesFolder, configuration: config)
            try photogrammetry.process(requests: [.modelFile(url: scan.usdzURL)])
            for try await output in photogrammetry.outputs {
                switch output {
                case .requestProgress(_, let fraction):
                    progress = fraction
                case .requestError(_, let error):
                    phase = .failed(error.localizedDescription)
                case .processingCancelled:
                    phase = .failed("Model building was cancelled.")
                case .processingComplete:
                    if scan.hasModel {
                        ScanFlow.exportOBJ(from: scan.usdzURL, to: scan.objURL)
                        phase = .done
                    } else if case .reconstructing = phase {
                        phase = .failed("No model was produced. Try a scan with more photos.")
                    }
                default:
                    break
                }
            }
        } catch {
            phase = .failed(error.localizedDescription)
        }
    }

    /// Best-effort OBJ (+ MTL) copy for tools that don't read USDZ. Blender reads the USDZ directly.
    nonisolated static func exportOBJ(from usdz: URL, to obj: URL) {
        let asset = MDLAsset(url: usdz)
        asset.loadTextures()
        guard MDLAsset.canExportFileExtension("obj") else { return }
        try? asset.export(to: obj)
    }
}
