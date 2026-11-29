import AppKit
import CoreText
import PDFKit
import Vision

// Add a searchable text layer only to pages with little embedded text.
// Use the same crop and orientation for the page image and Vision coordinates.
let args = CommandLine.arguments
guard args.count == 3, let document = PDFDocument(url: URL(fileURLWithPath: args[1])),
      !document.isLocked, document.pageCount > 0 else { exit(1) }
let font = CTFontCreateWithName("PingFangSC-Regular" as CFString, 12, nil)
var recognized = 0
for index in 0..<document.pageCount {
    try autoreleasepool {
        guard let page = document.page(at: index) else { return }
        let embedded = (page.string ?? "").filter { !$0.isWhitespace }
        guard embedded.count < 50 else { return }
        let box = page.bounds(for: .cropBox)
        let rotated = page.rotation % 180 != 0
        let size = rotated ? CGSize(width: box.height, height: box.width) : box.size
        guard size.width > 0, size.height > 0 else { return }
        let scale = 1900 / max(size.width, size.height)
        let raster = page.thumbnail(of: CGSize(width: size.width * scale, height: size.height * scale), for: .cropBox)
        guard let image = raster.cgImage(forProposedRect: nil, context: nil, hints: nil) else { return }
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.recognitionLanguages = ["zh-Hans", "en-US"]
        try VNImageRequestHandler(cgImage: image).perform([request])
        let lines = (request.results ?? []).compactMap { observation in
            observation.topCandidates(1).first.map { (observation.boundingBox, $0.string) }
        }
        guard lines.reduce(0, { $0 + $1.1.count }) > embedded.count else { return }

        let data = NSMutableData()
        var bounds = CGRect(origin: .zero, size: size)
        guard let sink = CGDataConsumer(data: data), let pdf = CGContext(consumer: sink, mediaBox: &bounds, nil) else { exit(2) }
        pdf.beginPDFPage(nil)
        pdf.draw(image, in: bounds)
        for (rect, text) in lines {
            let attr = NSAttributedString(string: text, attributes: [.font: font])
            let line = CTLineCreateWithAttributedString(attr)
            var ascent: CGFloat = 0, descent: CGFloat = 0
            let width = CTLineGetTypographicBounds(line, &ascent, &descent, nil)
            guard width > 0, ascent + descent > 0 else { continue }
            pdf.saveGState()
            pdf.translateBy(x: rect.minX * size.width, y: rect.minY * size.height)
            pdf.scaleBy(x: rect.width * size.width / width, y: rect.height * size.height / (ascent + descent))
            pdf.textMatrix = .identity
            pdf.textPosition = CGPoint(x: 0, y: descent)
            pdf.setTextDrawingMode(.invisible)
            CTLineDraw(line, pdf)
            pdf.restoreGState()
        }
        pdf.endPDFPage()
        pdf.closePDF()
        guard let searchable = PDFDocument(data: data as Data)?.page(at: 0) else { exit(2) }
        document.removePage(at: index)
        document.insert(searchable, at: index)
        recognized += 1
    }
}
guard recognized > 0 else { exit(3) }
guard document.write(to: URL(fileURLWithPath: args[2])) else { exit(2) }
