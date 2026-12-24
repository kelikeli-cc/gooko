import AVFoundation
import SwiftUI
import VisionKit

public struct QRScannerSheet: View {
    let onScanned: (String) -> Void
    @State private var torchOn = false
    @Environment(\.dismiss) private var dismiss

    public init(onScanned: @escaping (String) -> Void) {
        self.onScanned = onScanned
    }

    public var body: some View {
        NavigationStack {
            Group {
                if DataScannerViewController.isSupported && DataScannerViewController.isAvailable {
                    ZStack(alignment: .bottom) {
                        DataScannerRepresentable { code in
                            setTorch(false)
                            onScanned(code)
                            dismiss()
                        }
                        .ignoresSafeArea()

                        Text(L10n.t("pairing.qr.hint"))
                            .font(GookoFont.secondaryMedium)
                            .padding(.horizontal, 16)
                            .padding(.vertical, 10)
                            .glassEffect(.regular, in: .capsule)
                            .padding(.bottom, 36)
                    }
                } else {
                    ContentUnavailableView(
                        L10n.t("pairing.qr.unavailableTitle"),
                        systemImage: "qrcode.viewfinder",
                        description: Text(L10n.t("pairing.qr.unavailableDesc"))
                    )
                }
            }
            .navigationTitle(L10n.t("pairing.qr.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.t("common.cancel")) {
                        setTorch(false)
                        dismiss()
                    }
                }
                if hasTorch {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button {
                            torchOn.toggle()
                            setTorch(torchOn)
                        } label: {
                            Image(systemName: torchOn ? "flashlight.on.fill" : "flashlight.off.fill")
                        }
                        .accessibilityLabel(L10n.t(torchOn ? "pairing.qr.torchOffA11y" : "pairing.qr.torchOnA11y"))
                    }
                }
            }
            .onDisappear {
                setTorch(false)
            }
        }
    }

    private var hasTorch: Bool {
        AVCaptureDevice.default(for: .video)?.hasTorch == true
    }

    private func setTorch(_ enabled: Bool) {
        guard let device = AVCaptureDevice.default(for: .video), device.hasTorch else { return }
        do {
            try device.lockForConfiguration()
            device.torchMode = enabled ? .on : .off
            device.unlockForConfiguration()
        } catch {
            // Ignore torch errors on unsupported states.
        }
    }
}

/// Hosts `DataScannerViewController` inside a proper lifecycle wrapper so `startScanning()` runs in `viewDidAppear`.
private final class ScannerContainerController: UIViewController, DataScannerViewControllerDelegate {
    private let onFound: (String) -> Void
    private var scanner: DataScannerViewController?
    private var didEmit = false

    init(onFound: @escaping (String) -> Void) {
        self.onFound = onFound
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
        super.viewDidLoad()
        let vc = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.qr])],
            qualityLevel: .accurate,
            recognizesMultipleItems: false,
            isHighFrameRateTrackingEnabled: false,
            isPinchToZoomEnabled: true,
            isGuidanceEnabled: true,
            isHighlightingEnabled: true
        )
        vc.delegate = self
        addChild(vc)
        vc.view.frame = view.bounds
        vc.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(vc.view)
        vc.didMove(toParent: self)
        self.scanner = vc
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        try? scanner?.startScanning()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        scanner?.stopScanning()
    }

    func dataScanner(
        _ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]
    ) {
        guard !didEmit else { return }
        for item in addedItems {
            if case .barcode(let barcode) = item,
                let payload = barcode.payloadStringValue,
                PairingLinkParser.parseSafe(payload) != nil
            {
                didEmit = true
                dataScanner.stopScanning()
                onFound(payload)
                return
            }
        }
    }
}

private struct DataScannerRepresentable: UIViewControllerRepresentable {
    let onFound: (String) -> Void

    func makeUIViewController(context: Context) -> ScannerContainerController {
        ScannerContainerController(onFound: onFound)
    }

    func updateUIViewController(_ uiViewController: ScannerContainerController, context: Context) {}
}
