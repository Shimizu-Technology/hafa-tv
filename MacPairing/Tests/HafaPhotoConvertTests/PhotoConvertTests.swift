import CoreGraphics
import Darwin
import Foundation
import ImageIO
import Testing
import zlib
@testable import HafaPhotoConvert

// MARK: - Synthetic Fixture Builders

private let syntheticMarkers = [
    "SyntheticCamCorp",
    "TestModel-9000",
    "SyntheticLens50",
    "SYNTHETIC-EXIF-COMMENT",
    "SYNTHETIC-GPS-AREA",
    "SYNTHETIC-GPS-DATUM",
    "SYNTHETIC-MAKERNOTE-SECRET",
    "SYNTHETIC-XMP-SECRET",
    "SYNTHETIC-IPTC-CAPTION",
    "SYNTHETIC-JPEG-COMMENT",
    "SyntheticPhotographer",
    "SyntheticCity"
]

/// Builds a synthetic 4-quadrant CGImage (top-left Red, top-right Green, bottom-left Blue, bottom-right Yellow).
private func makeQuadrantImage(width: Int, height: Int, colorSpace: CGColorSpace = CGColorSpace(name: CGColorSpace.sRGB)!) -> CGImage {
    let ctx = CGContext(
        data: nil,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    )!
    let halfW = width / 2
    let halfH = height / 2
    // CGContext origin (0,0) is bottom-left.
    ctx.setFillColor(CGColor(colorSpace: colorSpace, components: [0.95, 0.05, 0.05, 1.0])!)
    ctx.fill(CGRect(x: 0, y: halfH, width: halfW, height: height - halfH)) // visual top-left: Red
    ctx.setFillColor(CGColor(colorSpace: colorSpace, components: [0.05, 0.90, 0.05, 1.0])!)
    ctx.fill(CGRect(x: halfW, y: halfH, width: width - halfW, height: height - halfH)) // visual top-right: Green
    ctx.setFillColor(CGColor(colorSpace: colorSpace, components: [0.05, 0.10, 0.95, 1.0])!)
    ctx.fill(CGRect(x: 0, y: 0, width: halfW, height: halfH)) // visual bottom-left: Blue
    ctx.setFillColor(CGColor(colorSpace: colorSpace, components: [0.95, 0.90, 0.05, 1.0])!)
    ctx.fill(CGRect(x: halfW, y: 0, width: width - halfW, height: halfH)) // visual bottom-right: Yellow
    return ctx.makeImage()!
}

private func encodeFixture(
    image: CGImage,
    uti: String,
    orientation: Int = 1,
    includeMetadata: Bool = true,
    quality: CGFloat = 0.92
) -> Data {
    let buffer = NSMutableData()
    let dest = CGImageDestinationCreateWithData(buffer, uti as CFString, 1, nil)!

    var properties: [CFString: Any] = [
        kCGImagePropertyOrientation: orientation,
        kCGImageDestinationLossyCompressionQuality: quality
    ]

    if includeMetadata {
        properties[kCGImagePropertyTIFFDictionary] = [
            kCGImagePropertyTIFFMake: "SyntheticCamCorp",
            kCGImagePropertyTIFFModel: "TestModel-9000",
            kCGImagePropertyTIFFOrientation: orientation
        ] as [CFString: Any]
        properties[kCGImagePropertyExifDictionary] = [
            kCGImagePropertyExifLensModel: "SyntheticLens50",
            kCGImagePropertyExifUserComment: "SYNTHETIC-EXIF-COMMENT"
        ] as [CFString: Any]
        properties[kCGImagePropertyGPSDictionary] = [
            kCGImagePropertyGPSLatitude: 12.3456,
            kCGImagePropertyGPSLatitudeRef: "N",
            kCGImagePropertyGPSLongitude: 45.6789,
            kCGImagePropertyGPSLongitudeRef: "E",
            kCGImagePropertyGPSMapDatum: "SYNTHETIC-GPS-DATUM"
        ] as [CFString: Any]
        properties[kCGImagePropertyIPTCDictionary] = [
            kCGImagePropertyIPTCCaptionAbstract: "SYNTHETIC-IPTC-CAPTION",
            kCGImagePropertyIPTCByline: ["SyntheticPhotographer"],
            kCGImagePropertyIPTCCity: "SyntheticCity"
        ] as [CFString: Any]
        properties[kCGImagePropertyMakerAppleDictionary] = [
            "17": "SYNTHETIC-MAKERNOTE-SECRET"
        ] as [String: Any]
    }

    CGImageDestinationAddImage(dest, image, properties as CFDictionary)
    let ok = CGImageDestinationFinalize(dest)
    precondition(ok, "Failed to encode synthetic fixture for \(uti)")

    var result = buffer as Data
    if includeMetadata && uti == "public.jpeg" {
        // Also splice an XMP APP1 packet and a COM segment into the JPEG fixture.
        let xmpPayload = Data("http://ns.adobe.com/xap/1.0/\0<?xpacket begin=\"\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?><x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\"><rdf:Description xmlns:dc=\"http://purl.org/dc/elements/1.1/\"><dc:description>SYNTHETIC-XMP-SECRET</dc:description></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end=\"w\"?>".utf8)
        let comPayload = Data("SYNTHETIC-JPEG-COMMENT".utf8)
        func segment(_ marker: UInt8, _ payload: Data) -> Data {
            var seg = Data([0xFF, marker])
            var lenBE = UInt16(payload.count + 2).bigEndian
            seg.append(Data(bytes: &lenBE, count: 2))
            seg.append(payload)
            return seg
        }
        var augmented = Data(result.prefix(2))
        augmented.append(segment(0xE1, xmpPayload))
        augmented.append(segment(0xFE, comPayload))
        augmented.append(result.dropFirst(2))
        result = augmented
    }
    return result
}

/// Samples RGB in sRGB at top-down pixel coordinates (x, y).
private func sampleRGB(_ jpegData: Data, x: Int, y: Int) -> (r: Int, g: Int, b: Int) {
    let src = CGImageSourceCreateWithData(jpegData as CFData, nil)!
    let img = CGImageSourceCreateImageAtIndex(src, 0, nil)!
    let w = img.width
    let h = img.height
    var buf = [UInt8](repeating: 0, count: w * h * 4)
    let srgb = CGColorSpace(name: CGColorSpace.sRGB)!
    let ctx = CGContext(
        data: &buf,
        width: w,
        height: h,
        bitsPerComponent: 8,
        bytesPerRow: w * 4,
        space: srgb,
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    )!
    ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
    let idx = (y * w + x) * 4
    return (Int(buf[idx]), Int(buf[idx + 1]), Int(buf[idx + 2]))
}

private func jpegDimensions(_ data: Data) -> (width: Int, height: Int) {
    let src = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary)!
    let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as! [CFString: Any]
    let w = (props[kCGImagePropertyPixelWidth] as! NSNumber).intValue
    let h = (props[kCGImagePropertyPixelHeight] as! NSNumber).intValue
    return (w, h)
}

/// Walks all JPEG markers and returns any APP/COM/reserved markers found.
private func listMetadataMarkers(_ data: Data) -> [UInt8] {
    let bytes = [UInt8](data)
    var found: [UInt8] = []
    var i = 2
    while i + 2 <= bytes.count {
        if bytes[i] != 0xFF { break }
        let m = bytes[i + 1]
        if m == 0xFF { i += 1; continue }
        if m == 0xD9 { break }
        let len = (Int(bytes[i + 2]) << 8) | Int(bytes[i + 3])
        if (m >= 0xE0 && m <= 0xEF) || m == 0xFE {
            found.append(m)
        }
        if m == 0xDA {
            var j = i + 2 + len
            while j < bytes.count {
                if bytes[j] != 0xFF { j += 1; continue }
                let next = bytes[j + 1]
                if next == 0x00 || (next >= 0xD0 && next <= 0xD7) { j += 2; continue }
                if next == 0xFF { j += 1; continue }
                break
            }
            i = j
            continue
        }
        i += 2 + len
    }
    return found
}

private func assertCleanOutputJPEG(_ data: Data, maxSide: Int) {
    #expect(PhotoConverter.isValidJPEG(data))
    #expect(data.count <= PhotoConverter.defaultMaxOutputBytes)

    // No fixture marker strings may survive anywhere in raw output bytes.
    for secret in syntheticMarkers {
        #expect(data.range(of: Data(secret.utf8)) == nil, "Found leaked metadata string \(secret)")
    }

    // Only JFIF APP0, ICC APP2, or Adobe APP14 may appear among APP/COM markers.
    let markers = listMetadataMarkers(data)
    for m in markers {
        #expect(m == 0xE0 || m == 0xE2 || m == 0xEE, "Unexpected JPEG marker 0x\(String(m, radix: 16))")
    }

    let src = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary)!
    #expect((CGImageSourceGetType(src) as String?) == "public.jpeg")
    #expect(CGImageSourceGetCount(src) == 1)

    let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as! [CFString: Any]
    #expect(props[kCGImagePropertyGPSDictionary] == nil)
    #expect(props[kCGImagePropertyExifDictionary] == nil)
    #expect(props[kCGImagePropertyTIFFDictionary] == nil)
    #expect(props[kCGImagePropertyIPTCDictionary] == nil)
    #expect(props[kCGImagePropertyMakerAppleDictionary] == nil)
    #expect(props[kCGImagePropertyOrientation] == nil)

    if let metadata = CGImageSourceCopyMetadataAtIndex(src, 0, nil),
       let tags = CGImageMetadataCopyTags(metadata) as? [CGImageMetadataTag] {
        #expect(tags.isEmpty)
    }

    let w = (props[kCGImagePropertyPixelWidth] as! NSNumber).intValue
    let h = (props[kCGImagePropertyPixelHeight] as! NSNumber).intValue
    #expect(w >= 1 && h >= 1)
    #expect(max(w, h) <= maxSide)
}

private func makeTempDir() throws -> URL {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("hafa-convert-test-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
}

private func makeMinimalPNG(width: Int, height: Int, zlibData: Data) -> Data {
    func chunk(_ type: String, _ payload: Data) -> Data {
        var out = Data()
        var lenBE = UInt32(payload.count).bigEndian
        out.append(Data(bytes: &lenBE, count: 4))
        let typeData = Data(type.utf8)
        out.append(typeData)
        out.append(payload)
        var crcInput = typeData
        crcInput.append(payload)
        let crcVal = crcInput.withUnsafeBytes { raw in
            zlib.crc32(0, raw.bindMemory(to: Bytef.self).baseAddress, uInt(crcInput.count))
        }
        var crcBE = UInt32(crcVal).bigEndian
        out.append(Data(bytes: &crcBE, count: 4))
        return out
    }

    var ihdr = Data()
    var wBE = UInt32(width).bigEndian
    var hBE = UInt32(height).bigEndian
    ihdr.append(Data(bytes: &wBE, count: 4))
    ihdr.append(Data(bytes: &hBE, count: 4))
    ihdr.append(contentsOf: [1, 0, 0, 0, 0]) // 1-bit grayscale

    var png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
    png.append(chunk("IHDR", ihdr))
    png.append(chunk("IDAT", zlibData))
    png.append(chunk("IEND", Data()))
    return png
}

private func compressZlib(_ raw: Data) -> Data {
    var destLen = compressBound(uLong(raw.count))
    var dest = Data(count: Int(destLen))
    let rc = dest.withUnsafeMutableBytes { outBuf in
        raw.withUnsafeBytes { inBuf in
            compress2(
                outBuf.bindMemory(to: Bytef.self).baseAddress,
                &destLen,
                inBuf.bindMemory(to: Bytef.self).baseAddress,
                uLong(raw.count),
                Z_BEST_SPEED
            )
        }
    }
    precondition(rc == Z_OK)
    dest.count = Int(destLen)
    return dest
}

private func executablePath() -> String {
    // Locate the compiled hafa-photo-convert binary next to the test bundle in .build/<arch>/<config>
    let bundleURL = Bundle(for: BundleFinder.self).bundleURL
    let binDir = bundleURL.deletingLastPathComponent()
    return binDir.appendingPathComponent("hafa-photo-convert").path
}

private final class BundleFinder {}

private func runCLI(_ args: [String]) throws -> (status: Int32, stdout: Data, stderr: Data, maxRSS: Int) {
    let pipeOut = Pipe()
    let pipeErr = Pipe()

    var pid: pid_t = 0
    var fileActions: posix_spawn_file_actions_t?
    posix_spawn_file_actions_init(&fileActions)
    defer { posix_spawn_file_actions_destroy(&fileActions) }
    posix_spawn_file_actions_adddup2(&fileActions, pipeOut.fileHandleForWriting.fileDescriptor, STDOUT_FILENO)
    posix_spawn_file_actions_adddup2(&fileActions, pipeErr.fileHandleForWriting.fileDescriptor, STDERR_FILENO)
    posix_spawn_file_actions_addclose(&fileActions, pipeOut.fileHandleForReading.fileDescriptor)
    posix_spawn_file_actions_addclose(&fileActions, pipeErr.fileHandleForReading.fileDescriptor)

    let tool = executablePath()
    let argvStrings = [tool] + args
    var cArgs: [UnsafeMutablePointer<CChar>?] = argvStrings.map { strdup($0) } + [nil]
    defer { for ptr in cArgs { free(ptr) } }
    var emptyEnv: [UnsafeMutablePointer<CChar>?] = [nil]

    let spawnRC = posix_spawn(&pid, tool, &fileActions, nil, &cArgs, &emptyEnv)
    pipeOut.fileHandleForWriting.closeFile()
    pipeErr.fileHandleForWriting.closeFile()
    precondition(spawnRC == 0, "posix_spawn failed: \(spawnRC) for \(tool)")

    let outData = pipeOut.fileHandleForReading.readDataToEndOfFile()
    let errData = pipeErr.fileHandleForReading.readDataToEndOfFile()

    var wstatus: Int32 = 0
    var usage = rusage()
    while wait4(pid, &wstatus, 0, &usage) < 0 && errno == EINTR {}
    let exitCode: Int32 = (wstatus & 0x7f) == 0 ? ((wstatus >> 8) & 0xff) : -1
    return (exitCode, outData, errData, Int(usage.ru_maxrss))
}

// MARK: - Tests

@Test func convertsJPEGHEICPNGWebPAndStripsAllMetadata() throws {
    let converter = PhotoConverter()
    let img = makeQuadrantImage(width: 2400, height: 1600)

    for (name, uti) in [("jpeg", "public.jpeg"), ("heic", "public.heic"), ("png", "public.png")] {
        let input = encodeFixture(image: img, uti: uti, orientation: 1, includeMetadata: true)
        // Confirm the source actually carries metadata before conversion.
        let src = CGImageSourceCreateWithData(input as CFData, nil)!
        let srcProps = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as! [CFString: Any]
        #expect(srcProps[kCGImagePropertyGPSDictionary] != nil, "\(name) fixture should carry GPS")
        #expect(srcProps[kCGImagePropertyTIFFDictionary] != nil, "\(name) fixture should carry TIFF/camera")
        #expect(srcProps[kCGImagePropertyIPTCDictionary] != nil, "\(name) fixture should carry IPTC")
        #expect(srcProps[kCGImagePropertyMakerAppleDictionary] != nil, "\(name) fixture should carry MakerNote")
        #expect(input.range(of: Data("SyntheticCamCorp".utf8)) != nil, "\(name) bytes should contain camera string")
        #expect(input.range(of: Data("SYNTHETIC-GPS-DATUM".utf8)) != nil, "\(name) bytes should contain GPS datum")
        #expect(input.range(of: Data("SYNTHETIC-IPTC-CAPTION".utf8)) != nil, "\(name) bytes should contain IPTC caption")
        #expect(input.range(of: Data("SYNTHETIC-EXIF-COMMENT".utf8)) != nil, "\(name) bytes should contain Exif comment")
        if name == "jpeg" {
            #expect(input.range(of: Data("SYNTHETIC-XMP-SECRET".utf8)) != nil, "jpeg fixture should carry XMP")
            #expect(input.range(of: Data("SYNTHETIC-JPEG-COMMENT".utf8)) != nil, "jpeg fixture should carry COM")
        }

        let pair = try converter.convertData(input)
        assertCleanOutputJPEG(pair.photo, maxSide: 1920)
        assertCleanOutputJPEG(pair.thumbnail, maxSide: 480)

        let pDim = jpegDimensions(pair.photo)
        #expect(pDim.width == 1920 && pDim.height == 1280, "\(name) photo dimensions")
        let tDim = jpegDimensions(pair.thumbnail)
        #expect(tDim.width == 480 && tDim.height == 320, "\(name) thumbnail dimensions")
    }

    // HEIC carrying explicit XMP metadata
    let xmpBuf = NSMutableData()
    let xmpDest = CGImageDestinationCreateWithData(xmpBuf, "public.heic" as CFString, 1, nil)!
    let xmpMeta = CGImageMetadataCreateMutable()
    CGImageMetadataSetValueWithPath(xmpMeta, nil, "dc:description" as CFString, "SYNTHETIC-XMP-SECRET" as CFString)
    CGImageDestinationAddImageAndMetadata(xmpDest, img, xmpMeta, nil)
    #expect(CGImageDestinationFinalize(xmpDest))
    let heicWithXMP = xmpBuf as Data
    #expect(heicWithXMP.range(of: Data("SYNTHETIC-XMP-SECRET".utf8)) != nil, "heic XMP fixture should carry XMP")
    let heicXMPPair = try converter.convertData(heicWithXMP)
    assertCleanOutputJPEG(heicXMPPair.photo, maxSide: 1920)
    assertCleanOutputJPEG(heicXMPPair.thumbnail, maxSide: 480)

    // Synthetic committed WebP fixture with EXIF + GPS + XMP
    let webpURL = Bundle.module.url(forResource: "synthetic", withExtension: "webp", subdirectory: "Fixtures")!
    let webpData = try Data(contentsOf: webpURL)
    #expect(webpData.range(of: Data("SyntheticCamCorp".utf8)) != nil)
    #expect(webpData.range(of: Data("SYNTHETIC-XMP-SECRET".utf8)) != nil)
    #expect(webpData.range(of: Data("SYNTHETIC-GPS-AREA".utf8)) != nil)

    let webpPair = try converter.convertData(webpData)
    assertCleanOutputJPEG(webpPair.photo, maxSide: 1920)
    assertCleanOutputJPEG(webpPair.thumbnail, maxSide: 480)
    let wDim = jpegDimensions(webpPair.photo)
    #expect(wDim.width == 32 && wDim.height == 24)
    let wtDim = jpegDimensions(webpPair.thumbnail)
    #expect(wtDim.width == 32 && wtDim.height == 24)
}

@Test func allEightOrientationsAreDrawnUprightByPixelPosition() throws {
    let converter = PhotoConverter()
    // Base stored buffer: 80x40
    // Stored corners: TL=Red, TR=Green, BL=Blue, BR=Yellow
    let base = makeQuadrantImage(width: 80, height: 40)

    enum Color { case red, green, blue, yellow }
    func classify(_ rgb: (r: Int, g: Int, b: Int)) -> Color {
        if rgb.r > 180 && rgb.g < 80 && rgb.b < 80 { return .red }
        if rgb.g > 160 && rgb.r < 80 && rgb.b < 80 { return .green }
        if rgb.b > 180 && rgb.r < 80 && rgb.g < 80 { return .blue }
        if rgb.r > 180 && rgb.g > 160 && rgb.b < 80 { return .yellow }
        fatalError("Unexpected RGB \(rgb)")
    }

    // Expected upright (width, height, TL, TR, BL, BR) for EXIF orientation 1...8
    let expectations: [(Int, Int, Int, Color, Color, Color, Color)] = [
        (1, 80, 40, .red,    .green,  .blue,   .yellow),
        (2, 80, 40, .green,  .red,    .yellow, .blue),
        (3, 80, 40, .yellow, .blue,   .green,  .red),
        (4, 80, 40, .blue,   .yellow, .red,    .green),
        (5, 40, 80, .red,    .blue,   .green,  .yellow),
        (6, 40, 80, .blue,   .red,    .yellow, .green),
        (7, 40, 80, .yellow, .green,  .blue,   .red),
        (8, 40, 80, .green,  .yellow, .red,    .blue)
    ]

    for uti in ["public.jpeg", "public.heic"] {
        for (orientation, expW, expH, tl, tr, bl, br) in expectations {
            let input = encodeFixture(image: base, uti: uti, orientation: orientation, includeMetadata: true, quality: 0.98)
            let pair = try converter.convertData(input)
            assertCleanOutputJPEG(pair.photo, maxSide: 1920)
            let dim = jpegDimensions(pair.photo)
            #expect(dim.width == expW && dim.height == expH, "\(uti) orient=\(orientation)")

            let mx = expW / 4
            let my = expH / 4
            #expect(classify(sampleRGB(pair.photo, x: mx, y: my)) == tl, "\(uti) orient=\(orientation) TL")
            #expect(classify(sampleRGB(pair.photo, x: expW - mx, y: my)) == tr, "\(uti) orient=\(orientation) TR")
            #expect(classify(sampleRGB(pair.photo, x: mx, y: expH - my)) == bl, "\(uti) orient=\(orientation) BL")
            #expect(classify(sampleRGB(pair.photo, x: expW - mx, y: expH - my)) == br, "\(uti) orient=\(orientation) BR")
        }
    }
}

@Test func wideColorDisplayP3ConvertsToSRGB() throws {
    let converter = PhotoConverter()
    let p3 = CGColorSpace(name: CGColorSpace.displayP3)!
    let ctx = CGContext(
        data: nil,
        width: 64,
        height: 64,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: p3,
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    )!
    ctx.setFillColor(CGColor(colorSpace: p3, components: [0.85, 0.25, 0.15, 1.0])!)
    ctx.fill(CGRect(x: 0, y: 0, width: 64, height: 64))
    let p3Img = ctx.makeImage()!

    let input = encodeFixture(image: p3Img, uti: "public.heic", includeMetadata: true)
    let pair = try converter.convertData(input)
    assertCleanOutputJPEG(pair.photo, maxSide: 1920)

    let src = CGImageSourceCreateWithData(pair.photo as CFData, nil)!
    let outImg = CGImageSourceCreateImageAtIndex(src, 0, nil)!
    let csName = outImg.colorSpace?.name as String?
    // Standard JFIF JPEG without ICC or with sRGB decodes into sRGB.
    #expect(csName == (CGColorSpace.sRGB as String))
    let rgb = sampleRGB(pair.photo, x: 32, y: 32)
    // Display P3 (0.85, 0.25, 0.15) maps to a brighter red in sRGB (~236, 52, 24).
    #expect(rgb.r > 210 && rgb.g < 80 && rgb.b < 60)
}

@Test func transparencyCompositesOntoBlack() throws {
    let converter = PhotoConverter()
    let srgb = CGColorSpace(name: CGColorSpace.sRGB)!
    let ctx = CGContext(
        data: nil,
        width: 64,
        height: 64,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: srgb,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    )!
    ctx.clear(CGRect(x: 0, y: 0, width: 64, height: 64))
    // Right half opaque white, left half fully transparent.
    ctx.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
    ctx.fill(CGRect(x: 32, y: 0, width: 32, height: 64))
    let pngImg = ctx.makeImage()!

    let input = encodeFixture(image: pngImg, uti: "public.png", includeMetadata: false)
    let pair = try converter.convertData(input)
    assertCleanOutputJPEG(pair.photo, maxSide: 1920)

    let left = sampleRGB(pair.photo, x: 10, y: 32)
    let right = sampleRGB(pair.photo, x: 52, y: 32)
    #expect(left.r < 10 && left.g < 10 && left.b < 10, "Transparent region must composite on black, got \(left)")
    #expect(right.r > 240 && right.g > 240 && right.b > 240, "Opaque white region must stay white, got \(right)")
}

@Test func tinyImageIsNotEnlargedAndPanoramasScaleProperly() throws {
    let converter = PhotoConverter()

    // Tiny image: 120x80 stays 120x80 for both photo and thumbnail
    let tiny = encodeFixture(image: makeQuadrantImage(width: 120, height: 80), uti: "public.png", includeMetadata: false)
    let tinyPair = try converter.convertData(tiny)
    let tp = jpegDimensions(tinyPair.photo)
    let tt = jpegDimensions(tinyPair.thumbnail)
    #expect(tp.width == 120 && tp.height == 80)
    #expect(tt.width == 120 && tt.height == 80)

    // Wide panorama: 6000x600 -> 1920x192 photo, 480x48 thumbnail
    let pano = encodeFixture(image: makeQuadrantImage(width: 6000, height: 600), uti: "public.jpeg", includeMetadata: false)
    let panoPair = try converter.convertData(pano)
    let pp = jpegDimensions(panoPair.photo)
    let pt = jpegDimensions(panoPair.thumbnail)
    #expect(pp.width == 1920 && pp.height == 192)
    #expect(pt.width == 480 && pt.height == 48)

    // Extreme narrow panorama: 4000x2 -> 1920x1 photo, 480x1 thumbnail (never 0)
    let sliver = encodeFixture(image: makeQuadrantImage(width: 4000, height: 2), uti: "public.png", includeMetadata: false)
    let sliverPair = try converter.convertData(sliver)
    let sp = jpegDimensions(sliverPair.photo)
    let st = jpegDimensions(sliverPair.thumbnail)
    #expect(sp.width == 1920 && sp.height == 1)
    #expect(st.width == 480 && st.height == 1)
}

@Test func refusesOver100MegapixelsBeforeDecoding() throws {
    // Valid 10001x10001 (100,020,001 px > 100 MP) 1-bit grayscale PNG compressed to ~16 KiB.
    let width = 10_001
    let height = 10_001
    let rowBytes = 1 + ((width + 7) / 8)
    let raw = Data(count: rowBytes * height)
    let bigPNG = makeMinimalPNG(width: width, height: height, zlibData: compressZlib(raw))

    let converter = PhotoConverter()
    #expect(throws: ConvertFailure.tooLarge) {
        _ = try converter.convertData(bigPNG)
    }
}

@Test func qualityFallbackTo70AndFailOverLimit() throws {
    // High-entropy noise image so quality 82 is significantly larger than quality 70.
    let w = 640
    let h = 480
    var state: UInt64 = 0x1234_5678_9ABC_DEF0
    var pixels = [UInt8](repeating: 255, count: w * h * 4)
    for i in stride(from: 0, to: pixels.count, by: 4) {
        state = state &* 6364136223846793005 &+ 1442695040888963407
        pixels[i] = UInt8((state >> 56) & 0xFF)
        pixels[i + 1] = UInt8((state >> 48) & 0xFF)
        pixels[i + 2] = UInt8((state >> 40) & 0xFF)
    }
    let srgb = CGColorSpace(name: CGColorSpace.sRGB)!
    let ctx = CGContext(data: &pixels, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: srgb, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    let noisePNG = encodeFixture(image: ctx.makeImage()!, uti: "public.png", includeMetadata: false)

    // Measure q82 size with generous limit.
    let full = try PhotoConverter().convertData(noisePNG)
    let q82Size = full.photo.count

    // Force fallback to q70 by setting limit just below q82 size.
    let fallbackConverter = PhotoConverter(maxOutputBytes: q82Size - 1)
    let fallback = try fallbackConverter.convertData(noisePNG)
    #expect(fallback.photo.count < q82Size)
    assertCleanOutputJPEG(fallback.photo, maxSide: 1920)

    // Force failure when even q70 exceeds the limit.
    let tooSmallConverter = PhotoConverter(maxOutputBytes: fallback.photo.count - 1)
    #expect(throws: ConvertFailure.tooLarge) {
        _ = try tooSmallConverter.convertData(noisePNG)
    }
}

@Test func rejectsTruncatedUnsupportedAndAnimatedInputs() throws {
    let converter = PhotoConverter()
    let img = makeQuadrantImage(width: 64, height: 48)

    // Truncated files -> .damaged
    let fullJPEG = encodeFixture(image: img, uti: "public.jpeg", includeMetadata: false)
    let fullPNG = encodeFixture(image: img, uti: "public.png", includeMetadata: false)
    let fullHEIC = encodeFixture(image: img, uti: "public.heic", includeMetadata: false)
    let webpURL = Bundle.module.url(forResource: "synthetic", withExtension: "webp", subdirectory: "Fixtures")!
    let fullWebP = try Data(contentsOf: webpURL)

    for (label, truncated) in [
        ("empty", Data()),
        ("jpeg-mid", fullJPEG.prefix(fullJPEG.count / 2)),
        ("jpeg-no-eoi", fullJPEG.dropLast(2)),
        ("png-mid", fullPNG.prefix(fullPNG.count / 2)),
        ("heic-mid", fullHEIC.prefix(fullHEIC.count / 2)),
        ("webp-mid", fullWebP.prefix(fullWebP.count / 2))
    ] {
        #expect(throws: ConvertFailure.damaged, "Expected damaged for \(label)") {
            _ = try converter.convertData(Data(truncated))
        }
    }

    // Unsupported formats: text, MP4 video header, TIFF, GIF -> .unsupported
    let tiffData = encodeFixture(image: img, uti: "public.tiff", includeMetadata: false)
    let gifBuf = NSMutableData()
    let gifDest = CGImageDestinationCreateWithData(gifBuf, "com.compuserve.gif" as CFString, 2, nil)!
    CGImageDestinationAddImage(gifDest, img, nil)
    CGImageDestinationAddImage(gifDest, img, nil)
    #expect(CGImageDestinationFinalize(gifDest))

    // Synthetic MP4 ftyp box
    let mp4Header = Data([0x00, 0x00, 0x00, 0x18]) + Data("ftypisom".utf8) + Data([0, 0, 0, 1]) + Data("isommp41".utf8)

    // Animated HEICS (2 frames)
    let heicsBuf = NSMutableData()
    let heicsDest = CGImageDestinationCreateWithData(heicsBuf, "public.heics" as CFString, 2, nil)!
    CGImageDestinationAddImage(heicsDest, img, nil)
    CGImageDestinationAddImage(heicsDest, img, nil)
    #expect(CGImageDestinationFinalize(heicsDest))

    // Animated PNG (APNG, 2 frames)
    let apngBuf = NSMutableData()
    let apngDest = CGImageDestinationCreateWithData(apngBuf, "public.png" as CFString, 2, nil)!
    let apngProps = [kCGImagePropertyPNGDictionary: [kCGImagePropertyAPNGDelayTime: 0.1]] as CFDictionary
    CGImageDestinationAddImage(apngDest, img, apngProps)
    CGImageDestinationAddImage(apngDest, img, apngProps)
    #expect(CGImageDestinationFinalize(apngDest))

    // Animated WebP (set VP8X animation flag bit 0x02 on synthetic WebP)
    var animWebP = fullWebP
    if let vp8xRange = animWebP.range(of: Data("VP8X".utf8)) {
        animWebP[vp8xRange.upperBound + 4] |= 0x02
    }

    for (label, payload) in [
        ("text", Data("not an image at all".utf8)),
        ("mp4", mp4Header),
        ("tiff", tiffData),
        ("animated-gif", gifBuf as Data),
        ("animated-heics", heicsBuf as Data),
        ("animated-apng", apngBuf as Data),
        ("animated-webp", animWebP)
    ] {
        #expect(throws: ConvertFailure.unsupported, "Expected unsupported for \(label)") {
            _ = try converter.convertData(payload)
        }
    }
}

@Test func wrongExtensionDecidesByContentOnly() throws {
    let dir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: dir) }

    // A HEIC stored with a .txt extension succeeds.
    let heic = encodeFixture(image: makeQuadrantImage(width: 100, height: 80), uti: "public.heic", includeMetadata: true)
    let misnamedGood = dir.appendingPathComponent("secret-file-name.txt")
    try heic.write(to: misnamedGood)
    let outPhoto = dir.appendingPathComponent("photo.jpg")
    let outThumb = dir.appendingPathComponent("thumb.jpg")

    let okRes = try runCLI([misnamedGood.path, outPhoto.path, outThumb.path])
    #expect(okRes.status == 0)
    #expect(okRes.stdout.isEmpty && okRes.stderr.isEmpty)
    assertCleanOutputJPEG(try Data(contentsOf: outPhoto), maxSide: 1920)
    assertCleanOutputJPEG(try Data(contentsOf: outThumb), maxSide: 480)

    // Plain text disguised as .jpg fails with unsupported (exit 2) and leaves no outputs.
    let misnamedBad = dir.appendingPathComponent("looks-like-photo.jpg")
    try Data("<html>not a jpeg</html>".utf8).write(to: misnamedBad)
    let badPhoto = dir.appendingPathComponent("bad-photo.jpg")
    let badThumb = dir.appendingPathComponent("bad-thumb.jpg")

    let badRes = try runCLI([misnamedBad.path, badPhoto.path, badThumb.path])
    #expect(badRes.status == ConvertFailure.unsupported.exitCode)
    #expect(badRes.stdout.isEmpty)
    #expect(badRes.stderr.range(of: Data("looks-like-photo".utf8)) == nil)
    #expect(!FileManager.default.fileExists(atPath: badPhoto.path))
    #expect(!FileManager.default.fileExists(atPath: badThumb.path))
}

@Test func outputSafetyMode0600NoOverwriteNoSymlinkNoLeftovers() throws {
    let dir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: dir) }

    let inputPath = dir.appendingPathComponent("input-sensitive-name.heic")
    let inputData = encodeFixture(image: makeQuadrantImage(width: 200, height: 120), uti: "public.heic", includeMetadata: true)
    try inputData.write(to: inputPath)

    // 1. Normal success: outputs have exact mode 0600 and CLI prints nothing.
    let photo = dir.appendingPathComponent("ok-photo.jpg")
    let thumb = dir.appendingPathComponent("ok-thumb.jpg")
    let res = try runCLI([inputPath.path, photo.path, thumb.path])
    #expect(res.status == 0)
    #expect(res.stdout.isEmpty && res.stderr.isEmpty)

    for p in [photo.path, thumb.path] {
        var st = stat()
        #expect(lstat(p, &st) == 0)
        #expect((st.st_mode & 0o7777) == 0o600, "Expected mode 0600 for \(p)")
    }

    // 2. Existing photo output: fails with cannotWrite (5), preserves existing file, creates no thumb.
    let existingPhoto = dir.appendingPathComponent("existing.jpg")
    let sentinel = Data("do-not-overwrite".utf8)
    try sentinel.write(to: existingPhoto)
    let freshThumb = dir.appendingPathComponent("should-not-exist-thumb.jpg")
    let existsRes = try runCLI([inputPath.path, existingPhoto.path, freshThumb.path])
    #expect(existsRes.status == ConvertFailure.cannotWrite.exitCode)
    #expect(try Data(contentsOf: existingPhoto) == sentinel)
    #expect(!FileManager.default.fileExists(atPath: freshThumb.path))

    // 3. Existing thumb output: fails with cannotWrite (5), cleans up newly created photo!
    let cleanupPhoto = dir.appendingPathComponent("must-be-cleaned-photo.jpg")
    let existingThumb = dir.appendingPathComponent("existing-thumb.jpg")
    try sentinel.write(to: existingThumb)
    let thumbExistsRes = try runCLI([inputPath.path, cleanupPhoto.path, existingThumb.path])
    #expect(thumbExistsRes.status == ConvertFailure.cannotWrite.exitCode)
    #expect(try Data(contentsOf: existingThumb) == sentinel)
    #expect(!FileManager.default.fileExists(atPath: cleanupPhoto.path), "Partial photo output must be removed on failure")

    // 4. Symlink output (dangling and pointing to target): fails with cannotWrite (5), never follows.
    let targetFile = dir.appendingPathComponent("symlink-target.txt")
    try sentinel.write(to: targetFile)
    let liveLink = dir.appendingPathComponent("live-link.jpg")
    try FileManager.default.createSymbolicLink(at: liveLink, withDestinationURL: targetFile)
    let danglingLink = dir.appendingPathComponent("dangling-link.jpg")
    let danglingTarget = dir.appendingPathComponent("never-created.jpg")
    try FileManager.default.createSymbolicLink(at: danglingLink, withDestinationURL: danglingTarget)

    let liveLinkRes = try runCLI([inputPath.path, liveLink.path, dir.appendingPathComponent("t1.jpg").path])
    #expect(liveLinkRes.status == ConvertFailure.cannotWrite.exitCode)
    #expect(try Data(contentsOf: targetFile) == sentinel)
    #expect(!FileManager.default.fileExists(atPath: dir.appendingPathComponent("t1.jpg").path))

    let danglingRes = try runCLI([inputPath.path, danglingLink.path, dir.appendingPathComponent("t2.jpg").path])
    #expect(danglingRes.status == ConvertFailure.cannotWrite.exitCode)
    #expect(!FileManager.default.fileExists(atPath: danglingTarget.path))
    #expect(!FileManager.default.fileExists(atPath: dir.appendingPathComponent("t2.jpg").path))

    // 5. Unwritable folder: fails with cannotWrite (5) and leaves nothing behind.
    let lockedDir = dir.appendingPathComponent("locked")
    try FileManager.default.createDirectory(at: lockedDir, withIntermediateDirectories: true)
    try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: lockedDir.path)
    defer { try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: lockedDir.path) }

    let lockedPhoto = lockedDir.appendingPathComponent("p.jpg")
    let lockedThumb = lockedDir.appendingPathComponent("t.jpg")
    let lockedRes = try runCLI([inputPath.path, lockedPhoto.path, lockedThumb.path])
    #expect(lockedRes.status == ConvertFailure.cannotWrite.exitCode)
    #expect(!FileManager.default.fileExists(atPath: lockedPhoto.path))
    #expect(!FileManager.default.fileExists(atPath: lockedThumb.path))

    // 6. Bad argument count -> usage (1), prints nothing.
    let usageRes = try runCLI([inputPath.path])
    #expect(usageRes.status == ConvertFailure.usage.exitCode)
    #expect(usageRes.stdout.isEmpty && usageRes.stderr.isEmpty)
}

@Test func converts48MegapixelHEICWithBoundedMemory() throws {
    let dir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: dir) }

    // Generate a real 48 MP (8000 x 6000) synthetic HEIC with GPS & camera metadata.
    let width = 8000
    let height = 6000
    let srgb = CGColorSpace(name: CGColorSpace.sRGB)!
    let heicPath = dir.appendingPathComponent("synthetic-48mp.heic")

    try autoreleasepool {
        let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: srgb,
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        )!
        // Draw a multi-band color pattern so HEVC encodes non-trivial tiles across 48 MP.
        let tileW = 400
        let tileH = 300
        for row in 0..<(height / tileH) {
            for col in 0..<(width / tileW) {
                let r = CGFloat((row * 7 + col * 3) % 20) / 20.0
                let g = CGFloat((row * 3 + col * 11) % 20) / 20.0
                let b = CGFloat((row * 5 + col * 13) % 20) / 20.0
                ctx.setFillColor(red: r, green: g, blue: b, alpha: 1.0)
                ctx.fill(CGRect(x: col * tileW, y: row * tileH, width: tileW, height: tileH))
            }
        }
        let img = ctx.makeImage()!
        let heicData = encodeFixture(image: img, uti: "public.heic", orientation: 6, includeMetadata: true, quality: 0.78)
        try heicData.write(to: heicPath)
    }

    let outPhoto = dir.appendingPathComponent("out-48mp.jpg")
    let outThumb = dir.appendingPathComponent("out-48mp-thumb.jpg")
    let res = try runCLI([heicPath.path, outPhoto.path, outThumb.path])
    #expect(res.status == 0)
    #expect(res.stdout.isEmpty && res.stderr.isEmpty)

    let peakMB = Double(res.maxRSS) / (1024.0 * 1024.0)
    print(String(format: "48MP HEIC conversion peak RSS: %.1f MiB", peakMB))
    // Keep memory usage bounded.
    #expect(peakMB < 512.0, "Peak RSS too high: \(peakMB) MiB")

    let photoData = try Data(contentsOf: outPhoto)
    let thumbData = try Data(contentsOf: outThumb)
    assertCleanOutputJPEG(photoData, maxSide: 1920)
    assertCleanOutputJPEG(thumbData, maxSide: 480)

    // Orientation 6 swaps 8000x6000 -> 1440x1920 photo, 360x480 thumb.
    let pDim = jpegDimensions(photoData)
    let tDim = jpegDimensions(thumbData)
    #expect(pDim.width == 1440 && pDim.height == 1920)
    #expect(tDim.width == 360 && tDim.height == 480)
}
