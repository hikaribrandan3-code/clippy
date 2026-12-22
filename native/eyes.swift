// What is in the picture and the sound, using the models built into macOS. Nothing leaves the Mac.
//   eyes look  <video> <samples per second>   faces, smiles, people, main subject, visible text, labels
//   eyes motion <video>                       how far the camera moved between frames
//   eyes listen <audio>                       laughter, horns, engines, music, applause and similar
import AVFoundation
import CoreImage
import Foundation
import SoundAnalysis
import Vision

func emit(_ value: Any) { FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: value)); print() }
func fail(_ why: String) -> Never { FileHandle.standardError.write((why + "\n").data(using: .utf8)!); exit(1) }
func r(_ v: CGFloat) -> Double { (Double(v) * 1000).rounded() / 1000 }
/// Vision measures from the bottom left; everything in Clippy measures from the top left.
func box(_ b: CGRect) -> [Double] { [r(b.minX), r(1 - b.maxY), r(b.width), r(b.height)] }

func frames(_ path: String, _ body: (CVPixelBuffer, Double) -> Void) {
  let asset = AVURLAsset(url: URL(fileURLWithPath: path))
  let wait = DispatchSemaphore(value: 0); var found: AVAssetTrack?
  Task { found = try? await asset.loadTracks(withMediaType: .video).first; wait.signal() }
  wait.wait()
  guard let track = found, let reader = try? AVAssetReader(asset: asset) else { fail("no picture") }
  let out = AVAssetReaderTrackOutput(track: track, outputSettings: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA])
  out.alwaysCopiesSampleData = false; reader.add(out); reader.startReading()
  while let s = out.copyNextSampleBuffer() {
    autoreleasepool { if let b = CMSampleBufferGetImageBuffer(s) { body(b, CMSampleBufferGetPresentationTimeStamp(s).seconds) } }
  }
}

func look(_ path: String, _ rate: Double) {
  var out: [[String: Any]] = []; var next = 0.0; var count = 0
  let smiles = CIDetector(ofType: CIDetectorTypeFace, context: nil, options: [CIDetectorAccuracy: CIDetectorAccuracyLow])
  frames(path) { pixels, time in
    guard time + 0.001 >= next else { return }
    next = time + 1 / rate - 0.01; count += 1
    let faces = VNDetectFaceRectanglesRequest(), people = VNDetectHumanRectanglesRequest(), subject = VNGenerateObjectnessBasedSaliencyImageRequest()
    people.upperBodyOnly = false
    var requests: [VNRequest] = [faces, people, subject]
    let text = VNRecognizeTextRequest(), labels = VNClassifyImageRequest()
    text.recognitionLevel = .accurate; text.minimumTextHeight = 0.02; text.recognitionLanguages = ["pt-BR", "en-US", "es-ES"]
    let slow = count % max(1, Int(rate)) == 1 || rate <= 1 // reading and naming once a second is plenty
    if slow { requests += [text, labels] }
    try? VNImageRequestHandler(cvPixelBuffer: pixels).perform(requests)
    var item: [String: Any] = ["t": r(time)]
    let found = (faces.results ?? []).filter { $0.confidence > 0.5 }
    if !found.isEmpty {
      item["faces"] = found.map { box($0.boundingBox) }
      if slow, let smiles {
        let image = CIImage(cvPixelBuffer: pixels)
        let n = smiles.features(in: image, options: [CIDetectorSmile: true]).filter { ($0 as? CIFaceFeature)?.hasSmile == true }.count
        if n > 0 { item["smiles"] = n }
      }
    }
    let bodies = (people.results ?? []).filter { $0.confidence > 0.5 }
    if !bodies.isEmpty { item["people"] = bodies.map { box($0.boundingBox) } }
    if let s = subject.results?.first?.salientObjects?.max(by: { $0.confidence < $1.confidence }) { item["subject"] = box(s.boundingBox) }
    if slow {
      let lines = (text.results ?? []).compactMap { $0.topCandidates(1).first }.filter { $0.confidence > 0.45 && $0.string.count > 1 }.map(\.string)
      if !lines.isEmpty { item["text"] = lines }
      item["labels"] = (labels.results ?? []).filter { $0.hasMinimumPrecision(0.3, forRecall: 0.5) }.prefix(6).map(\.identifier)
    }
    out.append(item)
  }
  emit(out)
}

func motion(_ path: String) {
  var last: CVPixelBuffer?; var moves: [[Double]] = []
  frames(path) { pixels, _ in
    defer { last = pixels }
    guard let last else { moves.append([0, 0]); return }
    let q = VNTranslationalImageRegistrationRequest(targetedCVPixelBuffer: last)
    try? VNImageRequestHandler(cvPixelBuffer: pixels).perform([q])
    guard let t = q.results?.first?.alignmentTransform else { moves.append([0, 0]); return }
    let (w, h) = (CGFloat(CVPixelBufferGetWidth(pixels)), CGFloat(CVPixelBufferGetHeight(pixels)))
    moves.append([(Double(t.tx / w) * 1e5).rounded() / 1e5, (Double(-t.ty / h) * 1e5).rounded() / 1e5])
  }
  emit(moves)
}

final class Ears: NSObject, SNResultsObserving {
  var out: [[String: Any]] = []
  func request(_ request: SNRequest, didProduce result: SNResult) {
    guard let c = result as? SNClassificationResult else { return }
    let top = c.classifications.prefix(5).filter { $0.confidence > 0.3 }
    if !top.isEmpty { out.append(["t": r(c.timeRange.start.seconds), "d": r(c.timeRange.duration.seconds), "heard": top.map { [$0.identifier, r($0.confidence)] as [Any] }]) }
  }
}
func listen(_ path: String) {
  guard let a = try? SNAudioFileAnalyzer(url: URL(fileURLWithPath: path)), let q = try? SNClassifySoundRequest(classifierIdentifier: .version1) else { fail("no sound") }
  q.windowDuration = CMTime(seconds: 1, preferredTimescale: 1000); q.overlapFactor = 0.5
  let ears = Ears(); try? a.add(q, withObserver: ears); a.analyze(); emit(ears.out)
}

let args = CommandLine.arguments
guard args.count > 2 else { fail("usage: eyes look|motion|listen <file>") }
switch args[1] {
case "look": look(args[2], args.count > 3 ? Double(args[3]) ?? 2 : 2)
case "motion": motion(args[2])
case "listen": listen(args[2])
default: fail("unknown command")
}
