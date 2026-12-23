import RealityKit
import SwiftUI

struct CaptureView: View {
    let flow: ScanFlow
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ZStack {
            switch flow.phase {
            case .capturing:
                captureScreen
            case .reconstructing:
                ReconstructionProgressView(name: flow.scan.name, progress: flow.progress)
            case .done:
                NavigationStack { ScanResultView(scan: flow.scan, onDone: { dismiss() }) }
            case .failed(let message):
                failedScreen(message)
            }
        }
        .interactiveDismissDisabled()
    }

    // MARK: Capture UI

    @ViewBuilder private var captureScreen: some View {
        if let session = flow.session {
            ObjectCaptureView(session: session)
                .ignoresSafeArea()
                .overlay(alignment: .top) { topBar }
                .overlay(alignment: .bottom) { bottomBar(session) }
        } else {
            ProgressView("Starting camera…")
        }
    }

    private var topBar: some View {
        HStack {
            Button("Cancel") {
                flow.cancel()
                ScanStore.delete(flow.scan)
                dismiss()
            }
            .buttonStyle(.bordered)
            Spacer()
            Text(flow.scan.name).font(.headline)
            Spacer()
            Text("Pass \(flow.passCount)").font(.subheadline).monospacedDigit()
        }
        .padding()
        .background(.ultraThinMaterial)
    }

    @ViewBuilder private func bottomBar(_ session: ObjectCaptureSession) -> some View {
        // Re-read the live session twice a second, so the screen can't miss a state change.
        TimelineView(.periodic(from: .now, by: 0.5)) { context in
            let state = session.state
            VStack(spacing: 12) {
                VStack(spacing: 6) {
                    Text(instruction(for: state)).font(.callout).multilineTextAlignment(.center)
                    if let warning = feedbackText(session.feedback) {
                        Text(warning).font(.callout.bold()).foregroundStyle(.yellow)
                    }
                    if case .capturing = state {
                        Text("\(session.numberOfShotsTaken) photos").monospacedDigit()
                    }
                }
                controls(session, state: state, now: context.date)
                if showDiagnostics {
                    diagnostics(session, state: state)
                }
            }
            .padding()
            .frame(maxWidth: .infinity)
            .background(.ultraThinMaterial)
            .onTapGesture(count: 3) { showDiagnostics.toggle() }
        }
    }

    @State private var showDiagnostics = true

    private func diagnostics(_ session: ObjectCaptureSession, state: ObjectCaptureSession.CaptureState) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("Build \(AppInfo.build) · iOS \(UIDevice.current.systemVersion) · \(AppInfo.deviceModel)")
            Text("state: \(String(describing: state))")
            Text("tracking: \(String(describing: session.cameraTracking))")
            Text("feedback: \(session.feedback.map { String(describing: $0) }.sorted().joined(separator: ", "))")
            Text("paused: \(session.isPaused) · shots: \(session.numberOfShotsTaken) · pass done: \(session.userCompletedScanPass)")
            Text("supported: \(ObjectCaptureSession.isSupported) · photogrammetry: \(PhotogrammetrySession.isSupported)")
            ForEach(flow.log.suffix(4), id: \.self) { Text($0) }
        }
        .font(.system(size: 10, design: .monospaced))
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
    }

    private func instruction(for state: ObjectCaptureSession.CaptureState) -> String {
        switch state {
        case .initializing:
            return "Starting LiDAR… Point at the object. If this doesn't change in a few seconds, tap Continue anyway."
        case .ready:
            return "Sit them still in good, even light. Point the dot at their head, about 50 cm away."
        case .detecting:
            return "Drag the box edges so it just fits the head and the top of the shoulders."
        case .capturing:
            if flow.scanPassComplete {
                return "Ring done. Do another pass from higher up (to catch the top of the head and hair), or Finish."
            }
            return "Walk slowly all the way round at eye level. Keep them still and looking ahead."
        case .finishing:
            return "Saving photos…"
        case .completed:
            return "Done."
        case .failed:
            return "Something went wrong."
        @unknown default:
            return ""
        }
    }

    private func feedbackText(_ feedback: Set<ObjectCaptureSession.Feedback>) -> String? {
        if feedback.contains(.movingTooFast) { return "Slow down" }
        if feedback.contains(.objectTooClose) { return "Move back a little" }
        if feedback.contains(.objectTooFar) { return "Move closer" }
        if feedback.contains(.environmentTooDark) { return "Too dark: add light" }
        if feedback.contains(.environmentLowLight) { return "Low light" }
        if feedback.contains(.outOfFieldOfView) { return "Keep the head in frame" }
        return nil
    }

    @ViewBuilder private func controls(_ session: ObjectCaptureSession,
                                       state: ObjectCaptureSession.CaptureState,
                                       now: Date) -> some View {
        switch state {
        case .initializing:
            // Fallback: if the session never reports .ready, let the user try to move on.
            if now.timeIntervalSince(flow.startedAt) > 4 {
                Button("Continue anyway") { flow.confirmBox() }
                    .buttonStyle(.bordered).controlSize(.large)
            }
        case .ready:
            Button("Continue") { flow.confirmBox() }
                .buttonStyle(.borderedProminent).controlSize(.large)
        case .detecting:
            HStack {
                Button("Reset box") { flow.resetBox() }.buttonStyle(.bordered)
                Button("Start scanning") { flow.startCapturing() }
                    .buttonStyle(.borderedProminent)
            }
            .controlSize(.large)
        case .capturing:
            HStack {
                if flow.scanPassComplete {
                    Button("Another pass") { flow.anotherPass() }.buttonStyle(.bordered)
                }
                Button("Finish") { flow.finishCapture() }
                    .buttonStyle(.borderedProminent)
                    .disabled(!flow.scanPassComplete && session.numberOfShotsTaken < 30)
            }
            .controlSize(.large)
        case .finishing:
            ProgressView()
        default:
            EmptyView()
        }
    }

    private func failedScreen(_ message: String) -> some View {
        VStack(spacing: 16) {
            Image(systemName: "exclamationmark.triangle").font(.largeTitle)
            Text("The scan didn't work").font(.title2.bold())
            Text(message).multilineTextAlignment(.center).foregroundStyle(.secondary)
            Text("The photos are kept. You can try building the model again from the scans list.")
                .font(.footnote).multilineTextAlignment(.center)
            Button("Close") { dismiss() }.buttonStyle(.borderedProminent)
        }
        .padding()
    }
}

struct ReconstructionProgressView: View {
    let name: String
    let progress: Double

    var body: some View {
        VStack(spacing: 16) {
            Text("Building \(name)'s 3D head").font(.title2.bold())
            ProgressView(value: progress)
            Text("\(Int(progress * 100))%").monospacedDigit()
            Text("This takes a few minutes. Keep the app open and the screen on.")
                .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }
        .padding(32)
    }
}
