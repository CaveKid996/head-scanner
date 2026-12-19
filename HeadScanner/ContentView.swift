import QuickLook
import RealityKit
import SwiftUI

struct ContentView: View {
    @State private var scans: [Scan] = []
    @State private var activeFlow: ScanFlow?
    @State private var askingName = false
    @State private var newName = ""
    @State private var errorMessage: String?

    private let demoAskName: Bool

    init(demoAskName: Bool = false) {
        self.demoAskName = demoAskName
    }

    private let supported = ObjectCaptureSession.isSupported || DemoMode.active

    var body: some View {
        NavigationStack {
            List {
                if !supported {
                    Section {
                        Label("This device can't scan. It needs an iPhone or iPad Pro with LiDAR on iOS 17 or later.",
                              systemImage: "exclamationmark.triangle")
                    }
                }
                Section {
                    tips
                }
                Section("Scans") {
                    if scans.isEmpty {
                        Text("No scans yet.").foregroundStyle(.secondary)
                    }
                    ForEach(scans) { scan in
                        NavigationLink(value: scan) { ScanRow(scan: scan) }
                    }
                    .onDelete { offsets in
                        offsets.map { scans[$0] }.forEach(ScanStore.delete)
                        reload()
                    }
                }
            }
            .navigationTitle("Head Scanner")
            .navigationDestination(for: Scan.self) { scan in
                ScanResultView(scan: scan, onRebuild: { activeFlow = ScanFlow(rebuild: scan) })
            }
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        newName = ""
                        askingName = true
                    } label: {
                        Label("New scan", systemImage: "camera.viewfinder")
                    }
                    .disabled(!supported)
                }
            }
            .alert("Who are you scanning?", isPresented: $askingName) {
                TextField("Name", text: $newName)
                Button("Start") { startScan() }
                Button("Cancel", role: .cancel) {}
            }
            .alert("Couldn't start", isPresented: .constant(errorMessage != nil)) {
                Button("OK") { errorMessage = nil }
            } message: {
                Text(errorMessage ?? "")
            }
            .fullScreenCover(item: $activeFlow, onDismiss: reload) { flow in
                CaptureView(flow: flow)
            }
            .onAppear {
                reload()
                if demoAskName { newName = "Archer"; askingName = true }
            }
        }
    }

    private var tips: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("For a good head scan").font(.headline)
            Text("• Sit them on a stool you can walk all the way round.")
            Text("• Bright, even light. No direct sun or strong shadows.")
            Text("• Hair tied back or tidy; plain top; no hat or glasses.")
            Text("• Ask them to stay still and look at one spot for about a minute.")
            Text("• Do one ring at eye level, then one from above.")
        }
        .font(.footnote)
    }

    private func startScan() {
        do {
            let scan = try ScanStore.newScan(named: newName)
            activeFlow = ScanFlow(newScan: scan)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func reload() { scans = ScanStore.all() }
}

struct ScanRow: View {
    let scan: Scan
    var body: some View {
        VStack(alignment: .leading) {
            Text(scan.name).font(.headline)
            HStack {
                Text(scan.date, style: .date)
                Text("·")
                Text(scan.hasModel ? "3D model ready" : "\(scan.imageCount) photos, no model yet")
            }
            .font(.caption).foregroundStyle(.secondary)
        }
    }
}

struct ScanResultView: View {
    let scan: Scan
    var onRebuild: (() -> Void)? = nil
    var onDone: (() -> Void)? = nil
    @State private var previewURL: URL?
    @State private var dimensions: ScanDimensions?
    @State private var dimensionsError: String?

    init(scan: Scan, onRebuild: (() -> Void)? = nil) {
        self.scan = scan
        self.onRebuild = onRebuild
    }

    init(scan: Scan, onDone: @escaping () -> Void) {
        self.scan = scan
        self.onDone = onDone
    }

    var body: some View {
        List {
            if scan.hasModel {
                Section {
                    Button {
                        previewURL = scan.usdzURL
                    } label: {
                        Label("View in 3D", systemImage: "cube")
                    }
                    ShareLink(item: scan.usdzURL) {
                        Label("Share USDZ (best for Blender)", systemImage: "square.and.arrow.up")
                    }
                    if scan.hasObj {
                        ShareLink(item: scan.objURL) {
                            Label("Share OBJ", systemImage: "square.and.arrow.up")
                        }
                    }
                } footer: {
                    Text("Files are also in the Files app under On My iPhone › Head Scanner › Scans. In Blender use File › Import › Universal Scene Description and pick the .usdz.")
                }
                Section {
                    if let dimensions {
                        LabeledContent("Width · X", value: dimensionText(dimensions.width))
                        LabeledContent("Height · Y", value: dimensionText(dimensions.height))
                        LabeledContent("Depth · Z", value: dimensionText(dimensions.depth))
                    } else if let dimensionsError {
                        Text(dimensionsError).foregroundStyle(.secondary)
                    } else {
                        ProgressView("Reading model bounds…")
                    }
                } header: {
                    Text("Model dimensions (estimated)")
                } footer: {
                    Text("These are the model's axis-aligned bounds, not anatomical measurements. They may include hair, shoulders, or scan artifacts; orientation and capture quality affect the result. Circumference and ear-to-ear distance are not calculated.")
                }
            }
            Section {
                Text("\(scan.imageCount) photos captured")
                if let onRebuild, scan.imageCount > 0 {
                    Button(scan.hasModel ? "Rebuild model" : "Build model", action: onRebuild)
                }
            }
            if let onDone {
                Section {
                    Button("Done", action: onDone).bold()
                }
            }
        }
        .navigationTitle(scan.name)
        .task(id: scan.usdzURL) {
            guard scan.hasModel else { return }
            do {
                let modelURL = scan.usdzURL
                let result = try await Task.detached(priority: .userInitiated) {
                    try ScanDimensions.load(from: modelURL)
                }.value
                dimensions = result
            } catch {
                dimensionsError = "Could not read model dimensions: \(error.localizedDescription)"
            }
        }
        .quickLookPreview($previewURL)
    }

    private func dimensionText(_ metres: Double) -> String {
        String(format: "%.1f cm", metres * 100)
    }
}
