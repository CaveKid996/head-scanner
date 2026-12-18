import SwiftUI

@main
struct HeadScannerApp: App {
    init() {
        if DemoMode.active { DemoMode.seedSampleScans() }
    }

    var body: some Scene {
        WindowGroup {
            if let screen = DemoMode.screen {
                DemoRootView(screen: screen)
            } else {
                ContentView()
            }
        }
    }
}
