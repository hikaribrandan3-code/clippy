// Clippy on the iPhone. The Mac does the editing and serves the screens; this app adds what Safari keeps back:
// Photos, a share sheet that is never blocked, haptics, the microphone, and a connection pinned to one Mac.
import AVFoundation
import CryptoKit
import Photos
import SwiftUI
import WebKit

/// The Mac this phone belongs to. The fingerprint comes from the code on the Mac's screen, not from the network.
struct Mac: Codable, Hashable {
    let origin: URL; let fingerprint: String?
    static func read(_ text: String) -> (mac: Mac, open: URL)? {
        guard let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)), let host = url.host, let scheme = url.scheme,
              var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        let note = Dictionary((url.fragment ?? "").split(separator: "&").compactMap { p -> (String, String)? in let kv = p.split(separator: "=", maxSplits: 1); return kv.count == 2 ? (String(kv[0]), String(kv[1])) : nil }, uniquingKeysWith: { a, _ in a })
        let print = note["cert"].flatMap { $0.count == 64 && $0.allSatisfy(\.isHexDigit) ? $0.lowercased() : nil }
        guard (scheme == "https" && print != nil) || (scheme == "http" && host == "localhost") else { return nil } // plain http only inside the simulator
        parts.fragment = nil; parts.query = nil; parts.path = "/"; guard let origin = parts.url else { return nil }
        parts.fragment = note["pair"].map { "pair=\($0)" }
        return (Mac(origin: origin, fingerprint: print), parts.url ?? origin)
    }
    static var saved: Mac? {
        get { UserDefaults.standard.data(forKey: "mac").flatMap { try? JSONDecoder().decode(Mac.self, from: $0) } }
        set { UserDefaults.standard.set(newValue.flatMap { try? JSONEncoder().encode($0) }, forKey: "mac") }
    }
    func owns(_ url: URL?) -> Bool { url?.scheme == origin.scheme && url?.host == origin.host && url?.port == origin.port }
    /// Only the exact certificate from the Mac's screen is accepted. Anything else on the network is refused.
    func answer(_ c: URLAuthenticationChallenge) -> (URLSession.AuthChallengeDisposition, URLCredential?) {
        guard c.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust else { return (.performDefaultHandling, nil) }
        guard let fingerprint, c.protectionSpace.host == origin.host, let trust = c.protectionSpace.serverTrust, let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first,
              SHA256.hash(data: SecCertificateCopyData(leaf) as Data).map({ String(format: "%02x", $0) }).joined() == fingerprint else { return (.cancelAuthenticationChallenge, nil) }
        return (.useCredential, URLCredential(trust: trust))
    }
}

@main struct ClippyApp: App {
    @State private var mac: Mac?; @State private var first: URL?; @State private var visit = 0
    init() {
        let test = UserDefaults.standard.string(forKey: "ClippyLink").flatMap(Mac.read) // set by tests in the simulator
        if let test { Mac.saved = test.mac }
        _mac = State(initialValue: test?.mac ?? Mac.saved); _first = State(initialValue: test?.open)
    }
    var body: some Scene {
        WindowGroup {
            if let mac { ClippyScreen(mac: mac, first: first, leave: { Mac.saved = nil; self.mac = nil }).id(visit) } else { ConnectScreen(found: connect) }
        }
    }
    private func connect(_ text: String) { guard let (m, open) = Mac.read(text) else { return }; first = open; Mac.saved = m; mac = m; visit += 1 }
}

// MARK: - Connecting

struct ConnectScreen: View {
    let found: (String) -> Void
    @State private var link = ""; @State private var wrong = false; @State private var scanning = false
    var body: some View {
        VStack(spacing: 18) {
            Spacer()
            Image(systemName: "scissors").font(.system(size: 44, weight: .bold)).padding(28).background(Circle().fill(Color(.secondarySystemBackground))).accessibilityHidden(true)
            Text("Connect to your Mac").font(.title.bold())
            Text("Start Clippy on your Mac with npm run phone, then scan the code it shows. Stay on the same Wi-Fi.").multilineTextAlignment(.center).foregroundStyle(.secondary)
            Spacer()
            Button { scanning = true } label: { Text("Scan the code").fontWeight(.semibold).frame(maxWidth: .infinity, minHeight: 36) }.buttonStyle(.borderedProminent).tint(.primary).foregroundStyle(Color(.systemBackground))
            TextField("Or paste the link from your Mac", text: $link).textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL).padding(14).background(RoundedRectangle(cornerRadius: 14).strokeBorder(Color(.separator))).onSubmit { use(link) }
            if wrong { Text("That is not a Clippy code. Use the one on your Mac’s screen.").font(.footnote).foregroundStyle(.red) }
        }
        .padding(24)
        .sheet(isPresented: $scanning) { Scanner { scanning = false; use($0) }.ignoresSafeArea() }
    }
    private func use(_ text: String) { wrong = Mac.read(text) == nil; if !wrong { found(text) } }
}

struct Scanner: UIViewControllerRepresentable {
    let found: (String) -> Void
    func makeUIViewController(context: Context) -> ScannerController { let c = ScannerController(); c.found = found; return c }
    func updateUIViewController(_: ScannerController, context: Context) {}
}
final class ScannerController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var found: ((String) -> Void)?
    private let session = AVCaptureSession(); private var layer: AVCaptureVideoPreviewLayer?
    override func viewDidLoad() {
        super.viewDidLoad(); view.backgroundColor = .black
        AVCaptureDevice.requestAccess(for: .video) { ok in DispatchQueue.main.async { ok ? self.begin() : self.say("Allow the camera for Clippy in Settings, or paste the link instead.") } }
    }
    private func begin() {
        guard let camera = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: camera), session.canAddInput(input) else { return say("There is no camera here. Paste the link instead.") }
        session.addInput(input); let out = AVCaptureMetadataOutput(); guard session.canAddOutput(out) else { return }; session.addOutput(out); out.setMetadataObjectsDelegate(self, queue: .main); out.metadataObjectTypes = [.qr]
        let l = AVCaptureVideoPreviewLayer(session: session); l.videoGravity = .resizeAspectFill; l.frame = view.bounds; view.layer.addSublayer(l); layer = l
        DispatchQueue.global().async { self.session.startRunning() }
    }
    private func say(_ text: String) { let t = UILabel(frame: view.bounds.insetBy(dx: 30, dy: 0)); t.text = text; t.textColor = .white; t.numberOfLines = 0; t.textAlignment = .center; t.autoresizingMask = [.flexibleWidth, .flexibleHeight]; view.addSubview(t) }
    override func viewDidLayoutSubviews() { super.viewDidLayoutSubviews(); layer?.frame = view.bounds }
    override func viewWillDisappear(_ animated: Bool) { super.viewWillDisappear(animated); session.stopRunning() }
    func metadataOutput(_: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from _: AVCaptureConnection) {
        guard let text = (objects.first as? AVMetadataMachineReadableCodeObject)?.stringValue, Mac.read(text) != nil else { return }
        session.stopRunning(); found?(text); found = nil
    }
}

// MARK: - Clippy itself

struct ClippyScreen: View {
    let mac: Mac; let first: URL?; let leave: () -> Void
    @State private var problem: String?; @State private var attempt = 0; @State private var loaded = false
    var body: some View {
        ZStack {
            Color(.systemBackground).ignoresSafeArea()
                        Web(mac: mac, first: attempt == 0 ? first : nil, problem: $problem, loaded: $loaded).id(attempt).ignoresSafeArea().opacity(problem == nil ? 1 : 0)
            if problem == nil && !loaded { ProgressView().accessibilityLabel("Connecting to your Mac") }
            if let problem {
                VStack(spacing: 14) {
                    Text("Your Mac isn’t answering").font(.title2.bold()); Text(problem).multilineTextAlignment(.center).foregroundStyle(.secondary)
                    Button("Try again") { self.problem = nil; loaded = false; attempt += 1 }.buttonStyle(.borderedProminent).tint(.primary).foregroundStyle(Color(.systemBackground)).padding(.top, 8)
                    Button("Connect to another Mac", action: leave).foregroundStyle(.secondary).frame(minHeight: 44)
                }.padding(32)
            }
        }
    }
}

struct Web: UIViewRepresentable {
    let mac: Mac; let first: URL?; @Binding var problem: String?; @Binding var loaded: Bool
    func makeCoordinator() -> Bridge { Bridge(mac: mac, trouble: { problem = $0 }, ready: { loaded = true }) }
    func makeUIView(context: Context) -> WKWebView {
        let c = WKWebViewConfiguration(); c.allowsInlineMediaPlayback = true; c.mediaTypesRequiringUserActionForPlayback = []; c.userContentController.add(context.coordinator, name: "clippy")
        let w = WKWebView(frame: .zero, configuration: c); w.navigationDelegate = context.coordinator; w.uiDelegate = context.coordinator; w.scrollView.contentInsetAdjustmentBehavior = .never; w.scrollView.bounces = false; w.isOpaque = false; w.backgroundColor = .systemBackground
        context.coordinator.web = w; w.load(URLRequest(url: first ?? mac.origin)); return w
    }
    func updateUIView(_: WKWebView, context: Context) {}
    static func dismantleUIView(_ w: WKWebView, coordinator _: Bridge) { w.configuration.userContentController.removeScriptMessageHandler(forName: "clippy") }
}

@MainActor final class Bridge: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    let mac: Mac; let trouble: (String) -> Void; let ready: () -> Void; weak var web: WKWebView?
    init(mac: Mac, trouble: @escaping (String) -> Void, ready: @escaping () -> Void) { self.mac = mac; self.trouble = trouble; self.ready = ready }
    func webView(_: WKWebView, didFinish _: WKNavigation!) { ready() }

    func webView(_: WKWebView, respondTo c: URLAuthenticationChallenge) async -> (URLSession.AuthChallengeDisposition, URLCredential?) { mac.answer(c) }
    func webView(_: WKWebView, decidePolicyFor a: WKNavigationAction) async -> WKNavigationActionPolicy {
        if mac.owns(a.request.url) || a.request.url?.scheme == "about" || a.request.url?.scheme == "blob" { return .allow }
        if a.navigationType == .linkActivated, let u = a.request.url, u.scheme == "https" { await UIApplication.shared.open(u) }
        return .cancel
    }
    func webView(_: WKWebView, didFailProvisionalNavigation _: WKNavigation!, withError e: Error) {
        let code = (e as NSError).code; if code == NSURLErrorCancelled && mac.fingerprint == nil { return }
        trouble([NSURLErrorCancelled, NSURLErrorServerCertificateUntrusted, NSURLErrorSecureConnectionFailed].contains(code) ? "It answered, but not with the certificate you scanned. If you moved or reset Clippy on your Mac, scan its code again." : "Check that Clippy is running on your Mac and that both are on the same Wi-Fi.")
    }
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { w.reload() } // iOS reclaims memory in the background
    func webView(_: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin, initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision { frame.isMainFrame && origin.host == mac.origin.host && type == .microphone ? .grant : .deny } // iOS still asks the person once

    func userContentController(_: WKUserContentController, didReceive m: WKScriptMessage) {
        guard m.frameInfo.isMainFrame, mac.owns(m.frameInfo.request.url), let b = m.body as? [String: Any], let id = b["id"] as? String, id.allSatisfy(\.isHexDigit), let action = b["action"] as? String else { return }
        let files = (b["files"] as? [[String: String]] ?? []).compactMap { f -> (URL, String)? in
            guard let path = f["url"], path.hasPrefix("/files/"), let url = URL(string: path, relativeTo: mac.origin)?.absoluteURL, mac.owns(url) else { return nil }
            return (url, (f["name"] ?? "Clippy.mp4").replacingOccurrences(of: "/", with: " "))
        }
        Task {
            do {
                switch action {
                case "haptic": if b["kind"] as? String == "done" { UINotificationFeedbackGenerator().notificationOccurred(.success) } else { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
                case "save": try await save(files, id)
                case "share": try await share(files, id)
                default: throw Trouble("This needs a newer Clippy app.")
                }
                reply(id, nil)
            } catch { reply(id, error.localizedDescription) }
        }
    }
    private func reply(_ id: String, _ problem: String?) { let text = problem.flatMap { try? JSONEncoder().encode($0) }.flatMap { String(data: $0, encoding: .utf8) } ?? "null"; web?.evaluateJavaScript("clippyNative('\(id)', \(problem == nil), \(text))") }
    private func progress(_ id: String, _ p: Double) { web?.evaluateJavaScript("window.clippyProgress?.('\(id)', \(p))") }

    private func save(_ files: [(URL, String)], _ id: String) async throws {
        guard !files.isEmpty else { throw Trouble("There is nothing to save.") }
        let ok = await PHPhotoLibrary.requestAuthorization(for: .addOnly); guard ok == .authorized || ok == .limited else { throw Trouble("Allow Clippy to add to Photos in Settings, then try again.") }
        try await fetch(files, id) { file in try await PHPhotoLibrary.shared().performChanges { PHAssetCreationRequest.forAsset().addResource(with: .video, fileURL: file, options: nil) } }
    }
    private func share(_ files: [(URL, String)], _ id: String) async throws {
        var got: [URL] = []; let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString); try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try await fetch(files, id) { f in let keep = dir.appendingPathComponent(f.lastPathComponent); try FileManager.default.moveItem(at: f, to: keep); got.append(keep) }
        guard let top = web?.window?.rootViewController else { return }
        let sheet = UIActivityViewController(activityItems: got, applicationActivities: nil); sheet.popoverPresentationController?.sourceView = web
        sheet.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: dir) }; (top.presentedViewController ?? top).present(sheet, animated: true)
    }
    /// One after another, three tries each, and a little extra time from iOS if the person leaves the app.
    private func fetch(_ files: [(URL, String)], _ id: String, then: (URL) async throws -> Void) async throws {
        var night = UIBackgroundTaskIdentifier.invalid; night = UIApplication.shared.beginBackgroundTask { UIApplication.shared.endBackgroundTask(night); night = .invalid }; defer { if night != .invalid { UIApplication.shared.endBackgroundTask(night) } }
        let cookies = await web?.configuration.websiteDataStore.httpCookieStore.allCookies().filter { $0.domain == mac.origin.host } ?? []
        for (i, (url, name)) in files.enumerated() {
            var request = URLRequest(url: url); request.allHTTPHeaderFields = HTTPCookie.requestHeaderFields(with: cookies); request.httpShouldHandleCookies = false
            for go in 1 ... 3 {
                let line = Line(mac) { p in Task { @MainActor in self.progress(id, (Double(i) + p) / Double(files.count)) } }; let session = URLSession(configuration: .ephemeral, delegate: line, delegateQueue: nil); defer { session.finishTasksAndInvalidate() }
                do { let file = try await line.get(session.downloadTask(with: request), name: name); defer { try? FileManager.default.removeItem(at: file) }; try await then(file); break }
                catch let t as Trouble { throw t } catch { if go == 3 { throw Trouble(i > 0 ? "\(i) of \(files.count) finished before your Mac stopped answering. Try again." : "Your Mac could not be reached. Try again.") }; try await Task.sleep(for: .seconds(go)) }
            }
        }
    }
}
struct Trouble: LocalizedError { let errorDescription: String?; init(_ text: String) { errorDescription = text } }

/// One download with progress, over the pinned connection.
final class Line: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    private let mac: Mac; private let progress: (Double) -> Void; private var done: CheckedContinuation<URL, Error>?; private var name = ""; private var file: Result<URL, Error>?
    init(_ mac: Mac, _ progress: @escaping (Double) -> Void) { self.mac = mac; self.progress = progress }
    func get(_ task: URLSessionDownloadTask, name: String) async throws -> URL { self.name = name; return try await withCheckedThrowingContinuation { done = $0; task.resume() } }
    func urlSession(_: URLSession, didReceive c: URLAuthenticationChallenge) async -> (URLSession.AuthChallengeDisposition, URLCredential?) { mac.answer(c) }
    func urlSession(_: URLSession, downloadTask _: URLSessionDownloadTask, didWriteData _: Int64, totalBytesWritten n: Int64, totalBytesExpectedToWrite all: Int64) { if all > 0 { progress(Double(n) / Double(all)) } }
    func urlSession(_: URLSession, downloadTask t: URLSessionDownloadTask, didFinishDownloadingTo temp: URL) {
        file = Result { guard (t.response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }; let to = FileManager.default.temporaryDirectory.appendingPathComponent(name); try? FileManager.default.removeItem(at: to); try FileManager.default.moveItem(at: temp, to: to); return to }
    }
    func urlSession(_: URLSession, task _: URLSessionTask, didCompleteWithError e: Error?) { done?.resume(with: e.map { .failure($0) } ?? file ?? .failure(URLError(.unknown))); done = nil }
}
