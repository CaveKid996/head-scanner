import SwiftUI

/// Screenshot/demo mode. Launch with `-demo home|name|ready|capture|building|result`.
/// Only used to show the screens in the simulator, which has no LiDAR or camera.
enum DemoMode {
    static var screen: String? { UserDefaults.standard.string(forKey: "demo") }
    static var active: Bool { screen != nil }

    /// Creates two sample scans (empty placeholder files) so the list has something in it.
    @discardableResult
    static func seedSampleScans() -> [Scan] {
        let fm = FileManager.default
        try? fm.removeItem(at: ScanStore.scansFolder)
        var made: [Scan] = []
        for (name, photos) in [("Archer", 84), ("Mia", 71)] {
            guard let scan = try? ScanStore.newScan(named: name) else { continue }
            for i in 0..<photos {
                fm.createFile(atPath: scan.imagesFolder.appendingPathComponent(String(format: "IMG_%04d.HEIC", i)).path,
                              contents: Data())
            }
            fm.createFile(atPath: scan.usdzURL.path, contents: Data())
            fm.createFile(atPath: scan.objURL.path, contents: Data())
            made.append(scan)
        }
        return made
    }
}

struct DemoRootView: View {
    let screen: String

    var body: some View {
        switch screen {
        case "capture":
            DemoCaptureView(state: .capturing)
        case "ready":
            DemoCaptureView(state: .detecting)
        case "building":
            ReconstructionProgressView(name: "Archer", progress: 0.62)
        case "result":
            NavigationStack {
                ScanResultView(scan: ScanStore.all().first(where: { $0.name == "Archer" })!, onDone: {})
            }
        default:
            ContentView(demoAskName: screen == "name")
        }
    }
}

/// A stand-in for the live camera screen. The real one shows the camera feed with
/// Apple's Object Capture guide (bounding box, then a ring that fills as you walk round).
struct DemoCaptureView: View {
    enum Step { case detecting, capturing }
    let state: Step

    var body: some View {
        ZStack {
            LinearGradient(colors: [Color(white: 0.18), Color(white: 0.08)], startPoint: .top, endPoint: .bottom)
                .ignoresSafeArea()
            VStack(spacing: 8) {
                ZStack {
                    Image(systemName: "person.crop.circle.fill")
                        .resizable().scaledToFit().frame(width: 190)
                        .foregroundStyle(.white.opacity(0.35))
                    if state == .detecting {
                        RoundedRectangle(cornerRadius: 8)
                            .stroke(.white, style: StrokeStyle(lineWidth: 3, dash: [10, 6]))
                            .frame(width: 240, height: 250)
                    } else {
                        Circle()
                            .trim(from: 0, to: 0.7)
                            .stroke(.white, style: StrokeStyle(lineWidth: 10, lineCap: .round))
                            .rotationEffect(.degrees(-90))
                            .frame(width: 270, height: 270)
                    }
                }
                Text("Simulated camera view")
                    .font(.caption).foregroundStyle(.white.opacity(0.6))
            }
        }
        .overlay(alignment: .top) {
            HStack {
                Button("Cancel") {}.buttonStyle(.bordered)
                Spacer()
                Text("Archer").font(.headline)
                Spacer()
                Text("Pass 1").font(.subheadline)
            }
            .padding()
            .background(.ultraThinMaterial)
        }
        .overlay(alignment: .bottom) {
            VStack(spacing: 12) {
                if state == .detecting {
                    Text("Drag the box edges so it just fits the head and the top of the shoulders.")
                        .font(.callout).multilineTextAlignment(.center)
                    HStack {
                        Button("Reset box") {}.buttonStyle(.bordered)
                        Button("Start scanning") {}.buttonStyle(.borderedProminent)
                    }
                    .controlSize(.large)
                } else {
                    Text("Walk slowly all the way round at eye level. Keep them still and looking ahead.")
                        .font(.callout).multilineTextAlignment(.center)
                    Text("Slow down").font(.callout.bold()).foregroundStyle(.yellow)
                    Text("47 photos").monospacedDigit()
                    Button("Finish") {}.buttonStyle(.borderedProminent).controlSize(.large)
                }
            }
            .padding()
            .frame(maxWidth: .infinity)
            .background(.ultraThinMaterial)
        }
        .preferredColorScheme(.dark)
    }
}
