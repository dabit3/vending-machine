import AVFoundation
import SwiftUI

/// Native QR scanner with camera preview (on physical devices) plus direct URL / event slug entry
/// so attendees can always open an event link, pickup token, or walk-up claim link.
struct QRScannerSheet: View {
    @Environment(\.dismiss) private var dismiss
    let onScanned: (DeepLink) -> Void

    @State private var manualInput: String = ""
    @State private var errorMessage: String?
    @State private var cameraAvailable: Bool = AVCaptureDevice.default(for: .video) != nil

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 20) {
                    if cameraAvailable {
                        CameraQRPreview { code in
                            handleCode(code)
                        }
                        .frame(height: 280)
                        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 16, style: .continuous)
                                .strokeBorder(PaperTheme.borderStrong, lineWidth: 1)
                        )
                    } else {
                        VStack(spacing: 10) {
                            Image(systemName: "qrcode.viewfinder")
                                .font(.system(size: 40, weight: .light))
                                .foregroundStyle(PaperTheme.mutedForeground)
                            Text("Camera unavailable on this device")
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(PaperTheme.foreground)
                            Text("Paste an event URL, pickup link, or event slug below.")
                                .font(.caption)
                                .foregroundStyle(PaperTheme.mutedForeground)
                                .multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 32)
                        .background(PaperTheme.surface)
                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 14, style: .continuous)
                                .strokeBorder(PaperTheme.border, style: StrokeStyle(lineWidth: 1, dash: [6, 4]))
                        )
                    }

                    VStack(alignment: .leading, spacing: 10) {
                        EyebrowText(text: "Open event or link")
                        TextField("trydevin.ai/hackathon or event-slug", text: $manualInput)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            .submitLabel(.go)
                            .onSubmit { submitManual() }
                            .padding(12)
                            .background(PaperTheme.card)
                            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .strokeBorder(PaperTheme.borderStrong, lineWidth: 1)
                            )

                        if let errorMessage {
                            Text(errorMessage)
                                .font(.caption)
                                .foregroundStyle(PaperTheme.destructive)
                        }

                        Button {
                            submitManual()
                        } label: {
                            Label("Open", systemImage: "arrow.right")
                        }
                        .buttonStyle(BrandButtonStyle())
                        .disabled(manualInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                    .paperCard()
                }
                .padding(20)
            }
            .background(PaperTheme.background)
            .navigationTitle("Scan or Open Link")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") { dismiss() }
                }
            }
        }
    }

    private func submitManual() {
        handleCode(manualInput)
    }

    private func handleCode(_ raw: String) {
        if let link = DeepLink.parse(raw) {
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
            dismiss()
            onScanned(link)
        } else {
            errorMessage = "Enter a valid Try Devin URL or event slug."
        }
    }
}

private struct CameraQRPreview: UIViewControllerRepresentable {
    let onDetect: (String) -> Void

    func makeUIViewController(context: Context) -> QRScannerViewController {
        let vc = QRScannerViewController()
        vc.onDetect = onDetect
        return vc
    }

    func updateUIViewController(_ uiViewController: QRScannerViewController, context: Context) {}
}

private final class QRScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onDetect: ((String) -> Void)?
    private let captureSession = AVCaptureSession()
    private var previewLayer: AVCaptureVideoPreviewLayer?
    private var hasDetected = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        guard let device = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: device),
              captureSession.canAddInput(input) else {
            return
        }
        captureSession.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard captureSession.canAddOutput(output) else { return }
        captureSession.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]

        let preview = AVCaptureVideoPreviewLayer(session: captureSession)
        preview.videoGravity = .resizeAspectFill
        preview.frame = view.bounds
        view.layer.addSublayer(preview)
        self.previewLayer = preview

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            self?.captureSession.startRunning()
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        previewLayer?.frame = view.bounds
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        if captureSession.isRunning {
            DispatchQueue.global(qos: .userInitiated).async { [weak self] in
                self?.captureSession.stopRunning()
            }
        }
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput,
        didOutput metadataObjects: [AVMetadataObject],
        from connection: AVCaptureConnection
    ) {
        guard !hasDetected,
              let obj = metadataObjects.first as? AVMetadataMachineReadableCodeObject,
              let code = obj.stringValue else {
            return
        }
        hasDetected = true
        captureSession.stopRunning()
        onDetect?(code)
    }
}
