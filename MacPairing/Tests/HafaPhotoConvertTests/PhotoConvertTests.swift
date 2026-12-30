import CoreGraphics
import CoreVideo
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
    "SYNTHETIC-TRAILER-SECRET",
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

private func makeSolidImage(width: Int, height: Int, r: CGFloat, g: CGFloat, b: CGFloat) -> CGImage {
    let srgb = CGColorSpace(name: CGColorSpace.sRGB)!
    let ctx = CGContext(
        data: nil,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: srgb,
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    )!
    ctx.setFillColor(red: r, green: g, blue: b, alpha: 1.0)
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
    return ctx.makeImage()!
}

private func makeGradientImage(width: Int, height: Int) -> CGImage {
    let srgb = CGColorSpace(name: CGColorSpace.sRGB)!
    let ctx = CGContext(
        data: nil,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: srgb,
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    )!
    for y in 0..<height {
        for x in stride(from: 0, to: width, by: 8) {
            ctx.setFillColor(
                red: CGFloat((x + y) % 256) / 255.0,
                green: CGFloat(y % 256) / 255.0,
                blue: CGFloat(x % 256) / 255.0,
                alpha: 1.0
            )
            ctx.fill(CGRect(x: x, y: y, width: 8, height: 1))
        }
    }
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
        let xmpPayload = Data("http://ns.adobe.com/xap/1.0/\0<?xpacket begin=\"\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?><x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\"><rdf:Description xmlns:dc=\"http://purl.org/dc/elements/1.1/\"><dc:description>SYNTHETIC-XMP-SECRET</dc:description></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end=\"w\"?>".utf8)
        let comPayload = Data("SYNTHETIC-JPEG-COMMENT".utf8)
        var augmented = Data(result.prefix(2))
        augmented.append(makeJPEGSegment(0xE1, xmpPayload))
        augmented.append(makeJPEGSegment(0xFE, comPayload))
        augmented.append(result.dropFirst(2))
        result = augmented
    }
    return result
}

private func makeJPEGSegment(_ marker: UInt8, _ payload: Data) -> Data {
    var seg = Data([0xFF, marker])
    var lenBE = UInt16(payload.count + 2).bigEndian
    seg.append(Data(bytes: &lenBE, count: 2))
    seg.append(payload)
    return seg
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

/// Walks all JPEG markers and returns any APP/COM markers found.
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

private func assertCleanOutputJPEG(_ data: Data, maxSide: Int, sourceLocation: SourceLocation = #_sourceLocation) {
    #expect(PhotoConverter.isValidOutputJPEG(data), sourceLocation: sourceLocation)
    #expect(data.count <= PhotoConverter.defaultMaxOutputBytes, sourceLocation: sourceLocation)

    // No fixture marker strings may survive anywhere in raw output bytes.
    for secret in syntheticMarkers {
        #expect(data.range(of: Data(secret.utf8)) == nil, "Found leaked metadata string \(secret)", sourceLocation: sourceLocation)
    }

    // Only JFIF APP0 may appear among APP/COM markers (no ICC APP2, Adobe APP14, EXIF, XMP, IPTC, COM).
    let markers = listMetadataMarkers(data)
    for m in markers {
        #expect(m == 0xE0, "Unexpected JPEG marker 0x\(String(m, radix: 16))", sourceLocation: sourceLocation)
    }

    let src = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary)!
    #expect((CGImageSourceGetType(src) as String?) == "public.jpeg", sourceLocation: sourceLocation)
    #expect(CGImageSourceGetCount(src) == 1, sourceLocation: sourceLocation)

    let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as! [CFString: Any]
    #expect(props[kCGImagePropertyGPSDictionary] == nil, sourceLocation: sourceLocation)
    #expect(props[kCGImagePropertyExifDictionary] == nil, sourceLocation: sourceLocation)
    #expect(props[kCGImagePropertyTIFFDictionary] == nil, sourceLocation: sourceLocation)
    #expect(props[kCGImagePropertyIPTCDictionary] == nil, sourceLocation: sourceLocation)
    #expect(props[kCGImagePropertyMakerAppleDictionary] == nil, sourceLocation: sourceLocation)
    #expect(props[kCGImagePropertyOrientation] == nil, sourceLocation: sourceLocation)

    if let metadata = CGImageSourceCopyMetadataAtIndex(src, 0, nil),
       let tags = CGImageMetadataCopyTags(metadata) as? [CGImageMetadataTag] {
        #expect(tags.isEmpty, sourceLocation: sourceLocation)
    }

    let w = (props[kCGImagePropertyPixelWidth] as! NSNumber).intValue
    let h = (props[kCGImagePropertyPixelHeight] as! NSNumber).intValue
    #expect(w >= 1 && h >= 1, sourceLocation: sourceLocation)
    #expect(max(w, h) <= maxSide, sourceLocation: sourceLocation)
}

private func makeTempDir() throws -> URL {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("hafa-convert-test-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
}

private func makePNGChunk(_ type: String, _ payload: Data, corruptCRC: Bool = false) -> Data {
    var out = Data()
    var lenBE = UInt32(payload.count).bigEndian
    out.append(Data(bytes: &lenBE, count: 4))
    let typeData = Data(type.utf8)
    out.append(typeData)
    out.append(payload)
    var crcInput = typeData
    crcInput.append(payload)
    var crcVal = UInt32(truncatingIfNeeded: crcInput.withUnsafeBytes { raw in
        zlib.crc32(0, raw.bindMemory(to: Bytef.self).baseAddress, uInt(crcInput.count))
    })
    if corruptCRC {
        crcVal ^= 0xFFFF_FFFF
    }
    var crcBE = crcVal.bigEndian
    out.append(Data(bytes: &crcBE, count: 4))
    return out
}

private func encodeProgressiveJPEG(_ image: CGImage, quality: CGFloat = 0.85) -> Data {
    let buffer = NSMutableData()
    let dest = CGImageDestinationCreateWithData(buffer, "public.jpeg" as CFString, 1, nil)!
    let props: [CFString: Any] = [
        kCGImageDestinationLossyCompressionQuality: quality,
        kCGImagePropertyJFIFDictionary: [kCGImagePropertyJFIFIsProgressive: true]
    ]
    CGImageDestinationAddImage(dest, image, props as CFDictionary)
    precondition(CGImageDestinationFinalize(dest), "Failed to encode synthetic progressive JPEG")
    return buffer as Data
}

private func makeNoiseImage(width: Int, height: Int) -> CGImage {
    var state: UInt64 = 0x1234_5678_9ABC_DEF0
    var pixels = [UInt8](repeating: 255, count: width * height * 4)
    for i in stride(from: 0, to: pixels.count, by: 4) {
        state = state &* 6364136223846793005 &+ 1442695040888963407
        pixels[i] = UInt8((state >> 56) & 0xFF)
        pixels[i + 1] = UInt8((state >> 48) & 0xFF)
        pixels[i + 2] = UInt8((state >> 40) & 0xFF)
    }
    let srgb = CGColorSpace(name: CGColorSpace.sRGB)!
    let ctx = CGContext(
        data: &pixels,
        width: width,
        height: height,
        bitsPerComponent: 8,
        bytesPerRow: width * 4,
        space: srgb,
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    )!
    return ctx.makeImage()!
}

private func makeMinimalPNG(
    width: Int,
    height: Int,
    bitDepth: UInt8 = 1,
    colorType: UInt8 = 0,
    interlace: UInt8 = 0,
    zlibData: Data
) -> Data {
    var ihdr = Data()
    var wBE = UInt32(width).bigEndian
    var hBE = UInt32(height).bigEndian
    ihdr.append(Data(bytes: &wBE, count: 4))
    ihdr.append(Data(bytes: &hBE, count: 4))
    ihdr.append(contentsOf: [bitDepth, colorType, 0, 0, interlace])

    var png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
    png.append(makePNGChunk("IHDR", ihdr))
    png.append(makePNGChunk("IDAT", zlibData))
    png.append(makePNGChunk("IEND", Data()))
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

private func assertSilent(
    _ res: (status: Int32, stdout: Data, stderr: Data, maxRSS: Int),
    _ context: String,
    sourceLocation: SourceLocation = #_sourceLocation
) {
    let outText = String(decoding: res.stdout, as: UTF8.self)
    let errText = String(decoding: res.stderr, as: UTF8.self)
    #expect(res.stdout.isEmpty, "Expected empty stdout (\(context)), captured: \(outText.debugDescription)", sourceLocation: sourceLocation)
    #expect(res.stderr.isEmpty, "Expected empty stderr (\(context)), captured: \(errText.debugDescription)", sourceLocation: sourceLocation)
}

// MARK: - Tests

@Test(.timeLimit(.minutes(2))) func convertsJPEGHEICPNGWebPAndStripsAllMetadata() throws {
    let converter = PhotoConverter()
    let img = makeQuadrantImage(width: 2400, height: 1600)

    for (name, uti) in [("jpeg", "public.jpeg"), ("heic", "public.heic"), ("png", "public.png")] {
        let input = encodeFixture(image: img, uti: uti, orientation: 1, includeMetadata: true)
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

private func datedFixture(_ uti: String, original: String?, digitized: String? = nil) -> Data {
    let buffer = NSMutableData()
    let dest = CGImageDestinationCreateWithData(buffer, uti as CFString, 1, nil)!
    var exif: [CFString: Any] = [kCGImagePropertyExifLensModel: "SyntheticLens50"]
    exif[kCGImagePropertyExifDateTimeOriginal] = original
    exif[kCGImagePropertyExifDateTimeDigitized] = digitized
    // When the file was last changed. It never counts.
    let tiff: [CFString: Any] = [kCGImagePropertyTIFFDateTime: "2024:02:03 04:05:06"]
    let properties: [CFString: Any] = [kCGImagePropertyExifDictionary: exif, kCGImagePropertyTIFFDictionary: tiff]
    CGImageDestinationAddImage(dest, makeSolidImage(width: 64, height: 48, r: 0.2, g: 0.5, b: 0.8), properties as CFDictionary)
    precondition(CGImageDestinationFinalize(dest))
    return buffer as Data
}

/// The committed WebP picture with other EXIF: one DateTimeOriginal.
private func datedWebP(_ text: String) throws -> Data {
    let url = Bundle.module.url(forResource: "synthetic", withExtension: "webp", subdirectory: "Fixtures")!
    let source = try Data(contentsOf: url)
    var exif = Data([0x4D, 0x4D, 0, 0x2A, 0, 0, 0, 8, 0, 1, 0x87, 0x69, 0, 4, 0, 0, 0, 1, 0, 0, 0, 0x1A, 0, 0, 0, 0])
    exif.append(contentsOf: [0, 1, 0x90, 0x03, 0, 2, 0, 0, 0, 20, 0, 0, 0, 0x2C, 0, 0, 0, 0])
    exif.append(Data(text.utf8) + Data([0]))
    var out = Data()
    var i = 12
    while i + 8 <= source.count {
        let size = Int(source[i + 4]) | Int(source[i + 5]) << 8 | Int(source[i + 6]) << 16 | Int(source[i + 7]) << 24
        let end = i + 8 + size + size % 2
        if source[i..<(i + 4)] == Data("EXIF".utf8) {
            var length = UInt32(exif.count).littleEndian
            out.append(Data("EXIF".utf8) + Data(bytes: &length, count: 4) + exif)
            if exif.count % 2 == 1 { out.append(0) }
        } else {
            out.append(source[i..<end])
        }
        i = end
    }
    var length = UInt32(out.count + 4).littleEndian
    return Data("RIFF".utf8) + Data(bytes: &length, count: 4) + Data("WEBP".utf8) + out
}

@Test(.timeLimit(.minutes(2))) func tellsTheCamerasDateAndNeverPutsItInThePictures() throws {
    let converter = PhotoConverter()
    func taken(_ data: Data) throws -> String? {
        let pair = try converter.convertData(data)
        for picture in [pair.photo, pair.thumbnail] {
            assertCleanOutputJPEG(picture, maxSide: 1920)
            #expect(picture.range(of: Data("2019:".utf8)) == nil)
        }
        return pair.taken
    }
    for uti in ["public.jpeg", "public.heic", "public.png"] {
        #expect(try taken(datedFixture(uti, original: "2019:06:14 15:42:10", digitized: "2020:01:02 03:04:05")) == "2019-06-14T15:42", "\(uti)")
        #expect(try taken(datedFixture(uti, original: nil, digitized: "2020:01:02 03:04:05")) == "2020-01-02T03:04", "\(uti)")
        #expect(try taken(datedFixture(uti, original: nil)) == nil, "\(uti): the file's own date doesn't count")
    }
    #expect(try taken(datedWebP("2019:06:14 15:42:10")) == "2019-06-14T15:42")
    for text in ["", "0000:00:00 00:00:00", "    :  :     :  :  ", "2019:06:14", "June 14, 2019, 3 PM"] {
        #expect(PhotoConverter.dateAndTime(text) == nil, "\(text)")
    }
    // No such day or time, so the other date in the file counts.
    for text in ["2019:00:14 15:42:10", "2019:99:14 15:42:10", "2019:06:00 15:42:10", "2019:06:31 15:42:10", "2019:02:30 15:42:10",
                 "2019:02:29 15:42:10", "1900:02:29 15:42:10", "2019:06:14 25:42:10", "2019:06:14 24:00:00", "2019:06:14 15:60:10",
                 "1899:12:31 15:42:10"] {
        #expect(PhotoConverter.dateAndTime(text) == nil, "\(text)")
        let exif = [kCGImagePropertyExifDateTimeOriginal: text, kCGImagePropertyExifDateTimeDigitized: "2020:01:02 03:04:05"]
        #expect(PhotoConverter.cameraDate([kCGImagePropertyExifDictionary: exif]) == "2020-01-02T03:04", "\(text)")
    }
    for (text, kept) in [("2020:02:29 23:59:59", "2020-02-29T23:59"), ("2000:02:29 00:00:00", "2000-02-29T00:00"),
                         ("1900:01:01 00:00:00", "1900-01-01T00:00"), ("2019:12:31 15:42:10", "2019-12-31T15:42")] {
        #expect(PhotoConverter.dateAndTime(text) == kept)
    }

    // The command writes it beside the photo, for its own account only, and nothing when there is none.
    let dir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    for (name, original) in [("dated", "2019:06:14 15:42:10"), ("undated", nil)] as [(String, String?)] {
        let input = dir.appendingPathComponent(name)
        try datedFixture("public.jpeg", original: original).write(to: input)
        let photo = input.path + ".jpg", note = photo + ".taken"
        #expect(try runCLI([input.path, photo, input.path + ".thumb.jpg"]).status == 0)
        #expect(FileManager.default.fileExists(atPath: photo))
        #expect(FileManager.default.fileExists(atPath: note) == (original != nil))
        if original != nil {
            #expect(try String(contentsOfFile: note, encoding: .utf8) == "2019-06-14T15:42")
            let mode = try FileManager.default.attributesOfItem(atPath: note)[.posixPermissions] as? Int
            #expect(mode == 0o600)
        }
    }
}

@Test(.timeLimit(.minutes(2))) func acceptsGainMapAndTrailingDataOnInputButStripsFromOutput() throws {
    let converter = PhotoConverter()
    let mainImg = makeQuadrantImage(width: 240, height: 160)

    // 1. Real HDR gain-map JPEG (contains a secondary gain-map image after the first EOI).
    let gmBuf = NSMutableData()
    let gmDest = CGImageDestinationCreateWithData(gmBuf, "public.jpeg" as CFString, 1, nil)!
    CGImageDestinationAddImage(gmDest, mainImg, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
    let gmW = 64
    let gmH = 64
    let auxInfo: [CFString: Any] = [
        kCGImageAuxiliaryDataInfoData: Data(repeating: 0x80, count: gmW * gmH) as CFData,
        kCGImageAuxiliaryDataInfoDataDescription: [
            kCGImagePropertyWidth: gmW,
            kCGImagePropertyHeight: gmH,
            kCGImagePropertyBytesPerRow: gmW,
            kCGImagePropertyPixelFormat: kCVPixelFormatType_OneComponent8
        ] as [CFString: Any]
    ]
    CGImageDestinationAddAuxiliaryDataInfo(gmDest, kCGImageAuxiliaryDataTypeHDRGainMap, auxInfo as CFDictionary)
    #expect(CGImageDestinationFinalize(gmDest))
    let gainMapJPEG = gmBuf as Data

    // Find the first EOI and confirm substantial trailing gain-map bytes follow it.
    let eoiMarker = Data([0xFF, 0xD9])
    let firstEOI = gainMapJPEG.range(of: eoiMarker)!
    let gainMapTrailer = Data(gainMapJPEG[firstEOI.upperBound...])
    #expect(gainMapTrailer.count > 100, "Gain-map JPEG should carry trailing data after the first EOI")
    #expect(PhotoConverter.isValidInputJPEG(gainMapJPEG))
    #expect(!PhotoConverter.isValidOutputJPEG(gainMapJPEG), "Strict output check must refuse trailing data after EOI")

    let gmPair = try converter.convertData(gainMapJPEG)
    assertCleanOutputJPEG(gmPair.photo, maxSide: 1920)
    assertCleanOutputJPEG(gmPair.thumbnail, maxSide: 480)
    let gmDim = jpegDimensions(gmPair.photo)
    #expect(gmDim.width == 240 && gmDim.height == 160)
    // Prove the gain-map trailer bytes do not appear in either output.
    let gmSample = Data(gainMapTrailer.prefix(32))
    #expect(gmPair.photo.range(of: gmSample) == nil)
    #expect(gmPair.thumbnail.range(of: gmSample) == nil)

    // 2. JPEG with an arbitrary maker trailer after EOI.
    let trailerBytes = Data("SYNTHETIC-TRAILER-SECRET-PAYLOAD-0123456789".utf8)
    let jpegWithTrailer = encodeFixture(image: mainImg, uti: "public.jpeg", includeMetadata: true) + trailerBytes
    #expect(PhotoConverter.isValidInputJPEG(jpegWithTrailer))
    #expect(!PhotoConverter.isValidOutputJPEG(jpegWithTrailer))

    let trailerPair = try converter.convertData(jpegWithTrailer)
    assertCleanOutputJPEG(trailerPair.photo, maxSide: 1920)
    assertCleanOutputJPEG(trailerPair.thumbnail, maxSide: 480)
    #expect(trailerPair.photo.range(of: trailerBytes) == nil)
    #expect(trailerPair.thumbnail.range(of: trailerBytes) == nil)

    // Strict output check also refuses even a single trailing zero byte after EOI.
    var outputWithTrailingZero = trailerPair.photo
    outputWithTrailingZero.append(0x00)
    #expect(!PhotoConverter.isValidOutputJPEG(outputWithTrailingZero))
}

@Test(.timeLimit(.minutes(2))) func strictOutputRejectsDisallowedSegmentsAndPaddedTables() throws {
    let converter = PhotoConverter()
    let basePair = try converter.convertData(encodeFixture(image: makeQuadrantImage(width: 64, height: 64), uti: "public.png", includeMetadata: false))
    let clean = basePair.photo
    #expect(PhotoConverter.isValidOutputJPEG(clean))

    func insertAfterSOI(_ marker: UInt8, _ payload: Data) -> Data {
        var out = Data(clean.prefix(2))
        out.append(makeJPEGSegment(marker, payload))
        out.append(clean.dropFirst(2))
        return out
    }

    // ICC APP2, Adobe APP14, DHP, EXP, DNL, DAC, COM, APP1 are all refused on strict output and stripped by stripDisallowedJPEGSegments.
    let disallowedCases: [(String, UInt8, Data)] = [
        ("ICC", 0xE2, Data("ICC_PROFILE\0".utf8) + Data([1, 1, 0xAA, 0xBB, 0xCC, 0xDD])),
        ("Adobe", 0xEE, Data("Adobe".utf8) + Data(repeating: 0, count: 7)),
        ("DHP", 0xDE, Data([8, 0, 64, 0, 64, 1, 1, 0x11, 0])),
        ("EXP", 0xDF, Data([0x10])),
        ("DNL", 0xDC, Data([0, 64])),
        ("DAC", 0xCC, Data([0, 1])),
        ("COM", 0xFE, Data("hidden".utf8)),
        ("APP1", 0xE1, Data("Exif\0\0test".utf8))
    ]

    for (label, marker, payload) in disallowedCases {
        let dirty = insertAfterSOI(marker, payload)
        #expect(!PhotoConverter.isValidOutputJPEG(dirty), "Strict output must refuse \(label)")
        let stripped = try PhotoConverter.stripDisallowedJPEGSegments(dirty)
        #expect(PhotoConverter.isValidOutputJPEG(stripped), "stripDisallowedJPEGSegments must strip \(label)")
    }

    // DQT with extra hidden trailing bytes must be refused on strict output.
    let badDQT = insertAfterSOI(0xDB, Data([0]) + Data(repeating: 16, count: 64) + Data("HIDDEN".utf8))
    #expect(!PhotoConverter.isValidOutputJPEG(badDQT))

    // DHT with extra hidden trailing bytes must be refused on strict output.
    let badDHT = insertAfterSOI(0xC4, Data([0]) + Data(repeating: 0, count: 16) + Data("HIDDEN".utf8))
    #expect(!PhotoConverter.isValidOutputJPEG(badDHT))

    // DRI with wrong length (> 4) must be refused on strict output.
    let badDRI = insertAfterSOI(0xDD, Data([0, 1, 0x41, 0x42]))
    #expect(!PhotoConverter.isValidOutputJPEG(badDRI))
}

@Test(.timeLimit(.minutes(2))) func embeddedThumbnailIsNeverUsedAsMainPicture() throws {
    // Encode a 2000x1500 BLUE image with an embedded EXIF thumbnail (160x120 BLUE).
    let blueBuf = NSMutableData()
    let blueDest = CGImageDestinationCreateWithData(blueBuf, "public.jpeg" as CFString, 1, nil)!
    CGImageDestinationAddImage(blueDest, makeSolidImage(width: 2000, height: 1500, r: 0.05, g: 0.10, b: 0.95), [
        kCGImageDestinationEmbedThumbnail: true,
        kCGImageDestinationLossyCompressionQuality: 0.85
    ] as CFDictionary)
    #expect(CGImageDestinationFinalize(blueDest))
    let blueWithThumb = blueBuf as Data

    // Extract APP1 (containing the embedded BLUE thumbnail) from blueWithThumb.
    let bb = [UInt8](blueWithThumb)
    var app1Data: Data?
    var i = 2
    while i + 4 <= bb.count {
        let m = bb[i + 1]
        if m == 0xDA { break }
        let len = (Int(bb[i + 2]) << 8) | Int(bb[i + 3])
        if m == 0xE1 {
            app1Data = Data(bb[i..<(i + 2 + len)])
            break
        }
        i += 2 + len
    }
    let embeddedThumbAPP1 = try #require(app1Data, "Expected ImageIO to embed APP1 thumbnail")

    // Encode a 2000x1500 GREEN main image without embedded thumbnail, then splice in the BLUE thumbnail APP1.
    let greenMain = encodeFixture(
        image: makeSolidImage(width: 2000, height: 1500, r: 0.05, g: 0.90, b: 0.05),
        uti: "public.jpeg",
        includeMetadata: false,
        quality: 0.85
    )
    var spliced = Data(greenMain.prefix(2))
    spliced.append(embeddedThumbAPP1)
    let gb = [UInt8](greenMain)
    var j = 2
    while j + 2 <= gb.count {
        let m = gb[j + 1]
        if m == 0xDA {
            spliced.append(Data(gb[j...]))
            break
        }
        let len = (Int(gb[j + 2]) << 8) | Int(gb[j + 3])
        if m != 0xE1 {
            spliced.append(Data(gb[j..<(j + 2 + len)]))
        }
        j += 2 + len
    }

    // Confirm the fixture actually triggers ImageIO's embedded thumbnail path when Always is omitted.
    let probeSrc = CGImageSourceCreateWithData(spliced as CFData, [kCGImageSourceShouldCache: false] as CFDictionary)!
    let embeddedOnly = try #require(CGImageSourceCreateThumbnailAtIndex(probeSrc, 0, [
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: 1920
    ] as CFDictionary))
    #expect(embeddedOnly.width == 160 && embeddedOnly.height == 120)

    // PhotoConverter MUST decode the full GREEN main picture, never the BLUE embedded thumbnail.
    let pair = try PhotoConverter().convertData(spliced)
    assertCleanOutputJPEG(pair.photo, maxSide: 1920)
    let dim = jpegDimensions(pair.photo)
    #expect(dim.width == 1920 && dim.height == 1440)
    let center = sampleRGB(pair.photo, x: dim.width / 2, y: dim.height / 2)
    #expect(center.g > 180 && center.r < 60 && center.b < 60, "Expected GREEN main picture, got \(center)")
}

@Test(.timeLimit(.minutes(2))) func rejectsMultiImageHEICPassingContainerCheck() throws {
    // A 2-image public.heic has major brand 'heic' and UTI 'public.heic', so only the multi-image count check rejects it.
    let buf = NSMutableData()
    let dest = CGImageDestinationCreateWithData(buf, "public.heic" as CFString, 2, nil)!
    CGImageDestinationAddImage(dest, makeSolidImage(width: 64, height: 64, r: 1, g: 0, b: 0), nil)
    CGImageDestinationAddImage(dest, makeSolidImage(width: 64, height: 64, r: 0, g: 1, b: 0), nil)
    #expect(CGImageDestinationFinalize(dest))
    let multiHeic = buf as Data

    // Confirm this fixture passes container sniffing and has count == 2.
    #expect(try PhotoConverter.sniffAndValidateContainer(multiHeic) == .heif)
    let src = CGImageSourceCreateWithData(multiHeic as CFData, [kCGImageSourceShouldCache: false] as CFDictionary)!
    #expect((CGImageSourceGetType(src) as String?) == "public.heic")
    #expect(CGImageSourceGetCount(src) == 2)

    #expect(throws: ConvertFailure.unsupported) {
        _ = try PhotoConverter().convertData(multiHeic)
    }
}

@Test(.timeLimit(.minutes(2))) func allEightOrientationsAreDrawnUprightByPixelPosition() throws {
    let converter = PhotoConverter()
    let base = makeQuadrantImage(width: 80, height: 40)

    enum Color: Equatable, CustomStringConvertible {
        case red, green, blue, yellow
        case unexpected(Int, Int, Int)

        var description: String {
            switch self {
            case .red: return "red"
            case .green: return "green"
            case .blue: return "blue"
            case .yellow: return "yellow"
            case .unexpected(let r, let g, let b): return "unexpected(\(r), \(g), \(b))"
            }
        }
    }

    func classify(_ rgb: (r: Int, g: Int, b: Int)) -> Color {
        if rgb.r > 180 && rgb.g < 80 && rgb.b < 80 { return .red }
        if rgb.g > 160 && rgb.r < 80 && rgb.b < 80 { return .green }
        if rgb.b > 180 && rgb.r < 80 && rgb.g < 80 { return .blue }
        if rgb.r > 180 && rgb.g > 160 && rgb.b < 80 { return .yellow }
        return .unexpected(rgb.r, rgb.g, rgb.b)
    }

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

@Test(.timeLimit(.minutes(2))) func wideColorDisplayP3ConvertsToSRGB() throws {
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
    #expect(csName == (CGColorSpace.sRGB as String))
    let rgb = sampleRGB(pair.photo, x: 32, y: 32)
    #expect(rgb.r > 210 && rgb.g < 80 && rgb.b < 60)
}

@Test(.timeLimit(.minutes(2))) func transparencyCompositesOntoBlack() throws {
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

@Test(.timeLimit(.minutes(2))) func convertsValidAdam7InterlacedPNG() throws {
    let buf = NSMutableData()
    let dest = CGImageDestinationCreateWithData(buf, "public.png" as CFString, 1, nil)!
    CGImageDestinationAddImage(dest, makeQuadrantImage(width: 65, height: 47), [
        kCGImagePropertyPNGDictionary: [kCGImagePropertyPNGInterlaceType: 1]
    ] as CFDictionary)
    #expect(CGImageDestinationFinalize(dest))
    let interlacedPNG = buf as Data
    // Confirm IHDR interlace byte is 1 (Adam7).
    #expect(interlacedPNG[28] == 1)

    let pair = try PhotoConverter().convertData(interlacedPNG)
    assertCleanOutputJPEG(pair.photo, maxSide: 1920)
    let dim = jpegDimensions(pair.photo)
    #expect(dim.width == 65 && dim.height == 47)
}

@Test(.timeLimit(.minutes(2))) func tinyImageIsNotEnlargedAndPanoramasScaleProperly() throws {
    let converter = PhotoConverter()

    let tiny = encodeFixture(image: makeQuadrantImage(width: 120, height: 80), uti: "public.png", includeMetadata: false)
    let tinyPair = try converter.convertData(tiny)
    let tp = jpegDimensions(tinyPair.photo)
    let tt = jpegDimensions(tinyPair.thumbnail)
    #expect(tp.width == 120 && tp.height == 80)
    #expect(tt.width == 120 && tt.height == 80)

    let pano = encodeFixture(image: makeQuadrantImage(width: 6000, height: 600), uti: "public.jpeg", includeMetadata: false)
    let panoPair = try converter.convertData(pano)
    let pp = jpegDimensions(panoPair.photo)
    let pt = jpegDimensions(panoPair.thumbnail)
    #expect(pp.width == 1920 && pp.height == 192)
    #expect(pt.width == 480 && pt.height == 48)

    let sliver = encodeFixture(image: makeQuadrantImage(width: 4000, height: 2), uti: "public.png", includeMetadata: false)
    let sliverPair = try converter.convertData(sliver)
    let sp = jpegDimensions(sliverPair.photo)
    let st = jpegDimensions(sliverPair.thumbnail)
    #expect(sp.width == 1920 && sp.height == 1)
    #expect(st.width == 480 && st.height == 1)
}

@Test(.timeLimit(.minutes(2))) func gamePicturesAreDrawnAgainInFiveSizesWithNothingHidden() throws {
    let converter = PhotoConverter()
    let formats = ["public.jpeg", "public.heic", "public.png"]
    for (width, height) in [(1600, 1000), (1000, 1600)] {
        for uti in formats {
            let source = encodeFixture(image: makeQuadrantImage(width: width, height: height), uti: uti)
            let pictures = try converter.convertDataForGames(source)
            let sizes = pictures.map(jpegDimensions)
            // The longest side counts, so a tall photo is as blurred as a wide one.
            #expect(sizes.map { max($0.width, $0.height) } == [12, 24, 48, 96, 1280])
            #expect(sizes.map { min($0.width, $0.height) } == [8, 15, 30, 60, 800])
            for (picture, size) in zip(pictures, sizes) {
                assertCleanOutputJPEG(picture, maxSide: 1920)
                #expect((size.width > size.height) == (width > height))
                // The same picture, the right way up.
                let red = sampleRGB(picture, x: size.width / 4, y: size.height / 4)
                let yellow = sampleRGB(picture, x: size.width * 3 / 4, y: size.height * 3 / 4)
                #expect(red.r > 180 && red.g < 90 && red.b < 90)
                #expect(yellow.r > 180 && yellow.g > 170 && yellow.b < 110)
            }
        }
    }
}

@Test(.timeLimit(.minutes(2))) func smallGamePicturesAreNeverEnlargedAndStayBlurredUntilTheLast() throws {
    for (width, sides) in [(400, [12, 24, 48, 96, 400]), (150, [6, 12, 25, 50, 150]), (3, [1, 1, 1, 1, 3])] {
        let small = encodeFixture(image: makeQuadrantImage(width: width, height: width * 3 / 4), uti: "public.png")
        #expect(try PhotoConverter().convertDataForGames(small).map(jpegDimensions).map(\.width) == sides)
    }
    let panorama = encodeFixture(image: makeQuadrantImage(width: 1900, height: 20), uti: "public.jpeg")
    let sizes = try PhotoConverter().convertDataForGames(panorama).map(jpegDimensions)
    #expect(sizes.map(\.width) == [12, 24, 48, 96, 1280])
    #expect(sizes.map(\.height) == [1, 1, 1, 1, 13])
}

@Test(.timeLimit(.minutes(2))) func gamesCommandWritesFivePrivateFilesOrNone() throws {
    let dir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: dir) }
    let input = dir.appendingPathComponent("in.jpg").path
    try encodeFixture(image: makeQuadrantImage(width: 600, height: 400), uti: "public.jpeg").write(to: URL(fileURLWithPath: input))
    let outputs = (0..<5).map { dir.appendingPathComponent("out-\($0).jpg").path }

    let good = try runCLI(["--games", input] + outputs)
    #expect(good.status == 0)
    #expect(good.stdout.isEmpty && good.stderr.isEmpty)
    for path in outputs {
        var info = stat()
        #expect(lstat(path, &info) == 0 && (info.st_mode & 0o7777) == 0o600)
        assertCleanOutputJPEG(try Data(contentsOf: URL(fileURLWithPath: path)), maxSide: 1920)
        try FileManager.default.removeItem(atPath: path)
    }

    // One file is in the way. It stays, and the others aren't left behind.
    let taken = Data("someone else's file".utf8)
    try taken.write(to: URL(fileURLWithPath: outputs[3]))
    #expect(try runCLI(["--games", input] + outputs).status == ConvertFailure.cannotWrite.exitCode)
    #expect(try Data(contentsOf: URL(fileURLWithPath: outputs[3])) == taken)
    #expect(try FileManager.default.contentsOfDirectory(atPath: dir.path).sorted() == ["in.jpg", "out-3.jpg"])

    let repeated = [outputs[0], outputs[0], outputs[1], outputs[2], outputs[4]]
    #expect(try runCLI(["--games", input] + repeated).status == ConvertFailure.cannotWrite.exitCode)
    #expect(try runCLI(["--games", input] + outputs.dropLast()).status == ConvertFailure.usage.exitCode)
}

@Test(.timeLimit(.minutes(2))) func refusesOver100MegapixelsBeforeDecoding() throws {
    let width = 10_001
    let height = 10_001
    let rowBytes = 1 + ((width + 7) / 8)
    let raw = Data(count: rowBytes * height)
    let bigPNG = makeMinimalPNG(width: width, height: height, zlibData: compressZlib(raw))

    let converter = PhotoConverter()
    #expect(throws: ConvertFailure.tooManyPixels) {
        _ = try converter.convertData(bigPNG)
    }
}

@Test(.timeLimit(.minutes(2))) func convertsValidUncommonSamplingAndArithmeticJPEGs() throws {
    let converter = PhotoConverter()
    let fixtures: [(name: String, expectedSOF: UInt8, expectedSampling: [JPEGSamplingFactor])] = [
        ("synthetic-411", 0xC0, [JPEGSamplingFactor(h: 4, v: 1), JPEGSamplingFactor(h: 1, v: 1), JPEGSamplingFactor(h: 1, v: 1)]),
        ("synthetic-22-12-12", 0xC0, [JPEGSamplingFactor(h: 2, v: 2), JPEGSamplingFactor(h: 1, v: 2), JPEGSamplingFactor(h: 1, v: 2)]),
        ("synthetic-arithmetic", 0xC9, [JPEGSamplingFactor(h: 2, v: 2), JPEGSamplingFactor(h: 1, v: 1), JPEGSamplingFactor(h: 1, v: 1)])
    ]

    for (name, expectedSOF, expectedSampling) in fixtures {
        let url = try #require(Bundle.module.url(forResource: name, withExtension: "jpg", subdirectory: "Fixtures"))
        let data = try Data(contentsOf: url)

        let frame = try #require(PhotoConverter.inspectInputJPEGFrame(data), "Expected frame header for \(name)")
        #expect(frame.sofMarker == expectedSOF, "\(name) SOF marker")
        #expect(frame.samplingFactors == expectedSampling, "\(name) sampling factors")
        #expect(!frame.supportsSubsampledCompletenessCheck, "\(name) must skip ImageIO subsampled completeness check")

        // Confirm ImageIO's subsampled decode genuinely misreports statusUnexpectedEOF on this complete file.
        let src = try #require(CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary))
        _ = CGImageSourceCreateImageAtIndex(src, 0, [
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceSubsampleFactor: 8
        ] as CFDictionary)
        #expect(CGImageSourceGetStatusAtIndex(src, 0) == .statusUnexpectedEOF, "\(name) should reproduce ImageIO unexpected-EOF bug")

        let pair = try converter.convertData(data)
        assertCleanOutputJPEG(pair.photo, maxSide: 1920)
        assertCleanOutputJPEG(pair.thumbnail, maxSide: 480)
        let dim = jpegDimensions(pair.photo)
        #expect(dim.width == 64 && dim.height == 64, "\(name) output dimensions")

        let tl = sampleRGB(pair.photo, x: 16, y: 16)
        let tr = sampleRGB(pair.photo, x: 48, y: 16)
        let bl = sampleRGB(pair.photo, x: 16, y: 48)
        let br = sampleRGB(pair.photo, x: 48, y: 48)
        #expect(tl.r > 180 && tl.g < 80 && tl.b < 80, "\(name) top-left red, got \(tl)")
        #expect(tr.g > 160 && tr.r < 80 && tr.b < 80, "\(name) top-right green, got \(tr)")
        #expect(bl.b > 180 && bl.r < 80 && bl.g < 80, "\(name) bottom-left blue, got \(bl)")
        #expect(br.r > 180 && br.g > 160 && br.b < 80, "\(name) bottom-right yellow, got \(br)")
    }
}

@Test(.timeLimit(.minutes(2))) func convertsCompleteProgressiveJPEGsAtManySizesAndRejectsCutShortProgressive() throws {
    let converter = PhotoConverter()
    let sizes = [
        (1, 1), (2, 2), (3, 5), (7, 7), (8, 8), (9, 9),
        (15, 17), (16, 16), (31, 33), (65, 47), (127, 129),
        (256, 256), (513, 389), (1920, 1080), (2400, 1600)
    ]

    for (w, h) in sizes {
        let img = (w >= 4 && h >= 4) ? makeQuadrantImage(width: w, height: h) : makeSolidImage(width: w, height: h, r: 0.8, g: 0.2, b: 0.1)
        let prog = encodeProgressiveJPEG(img, quality: 0.85)
        let frame = try #require(PhotoConverter.inspectInputJPEGFrame(prog))
        #expect(frame.sofMarker == 0xC2, "Expected progressive SOF2 for \(w)x\(h)")
        #expect(frame.supportsSubsampledCompletenessCheck)
        #expect(frame.completenessSubsampleFactor == 4)

        let pair = try converter.convertData(prog)
        assertCleanOutputJPEG(pair.photo, maxSide: 1920)
        assertCleanOutputJPEG(pair.thumbnail, maxSide: 480)
        let (expW, expH) = PhotoConverter.fitDimensions(width: w, height: h, maxSide: 1920)
        let dim = jpegDimensions(pair.photo)
        #expect(dim.width == expW && dim.height == expH, "Progressive \(w)x\(h) dimensions")
    }

    // Cut-short progressive JPEGs (with valid EOI appended) must fail as damaged.
    let fullProg = encodeProgressiveJPEG(makeNoiseImage(width: 256, height: 256), quality: 0.90)
    let firstSOS = try #require(fullProg.range(of: Data([0xFF, 0xDA]))).lowerBound
    var sawSub8Miss = false
    for frac in [0.10, 0.40, 0.60, 0.80, 0.90] {
        let cutAt = firstSOS + Int(Double(fullProg.count - firstSOS) * frac)
        let cutProg = Data(fullProg[0..<cutAt]) + Data([0xFF, 0xD9])

        // Check whether 1/8 subsample missed this cut (proving 1/4 is needed).
        let probeSrc = try #require(CGImageSourceCreateWithData(cutProg as CFData, [kCGImageSourceShouldCache: false] as CFDictionary))
        _ = CGImageSourceCreateImageAtIndex(probeSrc, 0, [
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceSubsampleFactor: 8
        ] as CFDictionary)
        if CGImageSourceGetStatusAtIndex(probeSrc, 0) == .statusComplete {
            sawSub8Miss = true
        }

        #expect(throws: ConvertFailure.damaged, "Expected damaged for progressive cut at \(Int(frac * 100))%") {
            _ = try converter.convertData(cutProg)
        }
    }
    #expect(sawSub8Miss, "Expected at least one cut-short progressive fixture to slip past 1/8 subsample")
}

@Test(.timeLimit(.minutes(2))) func convertsPNGWithBadAncillaryCRCAndExtraDataAfterCompleteImage() throws {
    let converter = PhotoConverter()
    let width = 64
    let height = 64

    // Build a valid 64x64 4-quadrant RGB PNG from raw scanlines so we can attach exact chunks.
    var ihdr = Data()
    var wBE = UInt32(width).bigEndian
    var hBE = UInt32(height).bigEndian
    ihdr.append(Data(bytes: &wBE, count: 4))
    ihdr.append(Data(bytes: &hBE, count: 4))
    ihdr.append(contentsOf: [8, 2, 0, 0, 0])

    var raw = Data()
    raw.reserveCapacity(height * (1 + width * 3))
    for y in 0..<height {
        raw.append(0)
        for x in 0..<width {
            if y < height / 2 && x < width / 2 {
                raw.append(contentsOf: [240, 20, 20])
            } else if y < height / 2 {
                raw.append(contentsOf: [20, 225, 20])
            } else if x < width / 2 {
                raw.append(contentsOf: [20, 30, 240])
            } else {
                raw.append(contentsOf: [240, 225, 20])
            }
        }
    }
    let zlibGood = compressZlib(raw)
    let sig = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])

    // 1. Bad CRC on ancillary tEXt chunk (before and after IDAT).
    let badTextBefore = sig
        + makePNGChunk("IHDR", ihdr)
        + makePNGChunk("tEXt", Data("Comment\0SYNTHETIC-JPEG-COMMENT".utf8), corruptCRC: true)
        + makePNGChunk("IDAT", zlibGood)
        + makePNGChunk("IEND", Data())
    let badTextAfter = sig
        + makePNGChunk("IHDR", ihdr)
        + makePNGChunk("IDAT", zlibGood)
        + makePNGChunk("tEXt", Data("Comment\0SYNTHETIC-JPEG-COMMENT".utf8), corruptCRC: true)
        + makePNGChunk("IEND", Data())

    // 2. Extra bytes inside IDAT after completed zlib stream.
    let extraInIDAT = sig
        + makePNGChunk("IHDR", ihdr)
        + makePNGChunk("IDAT", zlibGood + Data([0x00, 0x01, 0x02, 0x03]))
        + makePNGChunk("IEND", Data())

    // 3. Extra IDAT chunk after completed zlib stream.
    let extraIDATChunk = sig
        + makePNGChunk("IHDR", ihdr)
        + makePNGChunk("IDAT", zlibGood)
        + makePNGChunk("IDAT", Data([0x00, 0x01, 0x02, 0x03]))
        + makePNGChunk("IEND", Data())

    // 4. Extra uncompressed bytes inside zlib stream after all scanlines.
    let extraUncompressed = sig
        + makePNGChunk("IHDR", ihdr)
        + makePNGChunk("IDAT", compressZlib(raw + Data(repeating: 0x55, count: 64)))
        + makePNGChunk("IEND", Data())

    // 5. Extra trailing bytes after IEND.
    let extraAfterIEND = sig
        + makePNGChunk("IHDR", ihdr)
        + makePNGChunk("IDAT", zlibGood)
        + makePNGChunk("IEND", Data())
        + Data("SYNTHETIC-TRAILER-SECRET".utf8)

    for (label, png) in [
        ("bad-tEXt-crc-before", badTextBefore),
        ("bad-tEXt-crc-after", badTextAfter),
        ("extra-bytes-in-idat", extraInIDAT),
        ("extra-idat-chunk", extraIDATChunk),
        ("extra-uncompressed-in-zlib", extraUncompressed),
        ("extra-after-iend", extraAfterIEND)
    ] {
        let pair = try converter.convertData(png)
        assertCleanOutputJPEG(pair.photo, maxSide: 1920)
        assertCleanOutputJPEG(pair.thumbnail, maxSide: 480)
        let dim = jpegDimensions(pair.photo)
        #expect(dim.width == 64 && dim.height == 64, "\(label) dimensions")
        let tl = sampleRGB(pair.photo, x: 16, y: 16)
        #expect(tl.r > 180 && tl.g < 80 && tl.b < 80, "\(label) top-left red, got \(tl)")
    }
}

@Test(.timeLimit(.minutes(2))) func rejectsWhenSelfOutputCheckFails() throws {
    let validPNG = encodeFixture(image: makeQuadrantImage(width: 64, height: 64), uti: "public.png", includeMetadata: false)
    let dirtyJPEGWithEXIF = encodeFixture(image: makeQuadrantImage(width: 64, height: 64), uti: "public.jpeg", includeMetadata: true)
    let cleanPair = try PhotoConverter().convertData(validPNG)
    let jpegWithTrailer = cleanPair.photo + Data([0x00])

    for (label, badOutput) in [
        ("exif-left-in", dirtyJPEGWithEXIF),
        ("trailing-byte", jpegWithTrailer),
        ("non-jpeg-garbage", Data("not-a-jpeg".utf8))
    ] {
        let converter = PhotoConverter(candidateEncoder: { _, _ in badOutput })
        #expect(throws: ConvertFailure.damaged, "Self output check must reject \(label)") {
            _ = try converter.convertData(validPNG)
        }
    }

    // Fallback quality path must also run the self output check.
    let fallbackCheckConverter = PhotoConverter(
        maxOutputBytes: cleanPair.photo.count - 1,
        candidateEncoder: { _, quality in
            quality == PhotoConverter.primaryQuality ? cleanPair.photo : dirtyJPEGWithEXIF
        }
    )
    #expect(throws: ConvertFailure.damaged, "Fallback quality output must also fail self output check when dirty") {
        _ = try fallbackCheckConverter.convertData(validPNG)
    }
}

@Test(.timeLimit(.minutes(2))) func rejectsWhenImageIOTypeMismatchesContainer() throws {
    // Build a 1-image HEIC body whose ftyp box has major brand 'mif1' (passes container sniff as .heif)
    // and compatible brand 'avci' (causing ImageIO to identify it as 'public.avci', not public.heic/heif).
    let heic = encodeFixture(image: makeQuadrantImage(width: 64, height: 64), uti: "public.heic", includeMetadata: false)
    let origFtypSize = Int((UInt32(heic[0]) << 24) | (UInt32(heic[1]) << 16) | (UInt32(heic[2]) << 8) | UInt32(heic[3]))
    var ftyp = Data()
    var ftypSizeBE = UInt32(20).bigEndian
    ftyp.append(Data(bytes: &ftypSizeBE, count: 4))
    ftyp.append(Data("ftypmif1".utf8))
    ftyp.append(contentsOf: [0, 0, 0, 0])
    ftyp.append(Data("avci".utf8))
    let avciDisguisedAsMif1 = ftyp + heic.dropFirst(origFtypSize)

    // Confirm container sniff accepts it as .heif and ImageIO reports complete 1-image public.avci.
    #expect(try PhotoConverter.sniffAndValidateContainer(avciDisguisedAsMif1) == .heif)
    let src = try #require(CGImageSourceCreateWithData(avciDisguisedAsMif1 as CFData, [kCGImageSourceShouldCache: false] as CFDictionary))
    #expect(CGImageSourceGetStatus(src) == .statusComplete)
    #expect((CGImageSourceGetType(src) as String?) == "public.avci")
    #expect(CGImageSourceGetCount(src) == 1)

    // Only verifyImageIOType rejects this file; removing it would allow conversion to succeed.
    #expect(throws: ConvertFailure.unsupported) {
        _ = try PhotoConverter().convertData(avciDisguisedAsMif1)
    }
}

@Test(.timeLimit(.minutes(2))) func realBinaryEnforcesSelfTimeoutViaSIGALRM() throws {
    let dir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: dir) }

    // A named pipe with no writer blocks open(O_RDONLY) in the real binary until its own SIGALRM fires.
    let fifoPath = dir.appendingPathComponent("stall.fifo").path
    #expect(mkfifo(fifoPath, 0o600) == 0)

    let outPhoto = dir.appendingPathComponent("photo.jpg").path
    let outThumb = dir.appendingPathComponent("thumb.jpg").path

    let pipeOut = Pipe()
    let pipeErr = Pipe()
    var fileActions: posix_spawn_file_actions_t?
    posix_spawn_file_actions_init(&fileActions)
    defer { posix_spawn_file_actions_destroy(&fileActions) }
    posix_spawn_file_actions_adddup2(&fileActions, pipeOut.fileHandleForWriting.fileDescriptor, STDOUT_FILENO)
    posix_spawn_file_actions_adddup2(&fileActions, pipeErr.fileHandleForWriting.fileDescriptor, STDERR_FILENO)
    posix_spawn_file_actions_addclose(&fileActions, pipeOut.fileHandleForReading.fileDescriptor)
    posix_spawn_file_actions_addclose(&fileActions, pipeErr.fileHandleForReading.fileDescriptor)

    let tool = executablePath()
    let argvStrings = [tool, fifoPath, outPhoto, outThumb]
    var cArgs: [UnsafeMutablePointer<CChar>?] = argvStrings.map { strdup($0) } + [nil]
    defer { for ptr in cArgs { free(ptr) } }
    var emptyEnv: [UnsafeMutablePointer<CChar>?] = [nil]

    var pid: pid_t = 0
    let spawnRC = posix_spawn(&pid, tool, &fileActions, nil, &cArgs, &emptyEnv)
    pipeOut.fileHandleForWriting.closeFile()
    pipeErr.fileHandleForWriting.closeFile()
    #expect(spawnRC == 0, "posix_spawn failed with \(spawnRC)")

    var reaped = false
    defer {
        if !reaped && pid > 0 {
            _ = kill(pid, SIGKILL)
            var s: Int32 = 0
            while waitpid(pid, &s, 0) < 0 && errno == EINTR {}
        }
    }

    let start = Date()
    let deadline = start.addingTimeInterval(Double(PhotoConverter.selfTimeoutSeconds) + 7.0)
    var wstatus: Int32 = 0
    while Date() < deadline {
        let r = waitpid(pid, &wstatus, WNOHANG)
        if r == pid {
            reaped = true
            break
        }
        usleep(50_000)
    }

    let elapsed = Date().timeIntervalSince(start)
    if !reaped && pid > 0 {
        _ = kill(pid, SIGKILL)
        var s: Int32 = 0
        while waitpid(pid, &s, 0) < 0 && errno == EINTR {}
        reaped = true
        #expect(Bool(false), "Real binary did not self-terminate via SIGALRM within \(elapsed) s")
        return
    }
    let termSignal = wstatus & 0x7f
    #expect(termSignal == SIGALRM, "Expected termination by SIGALRM (\(SIGALRM)), got wstatus=0x\(String(wstatus, radix: 16))")
    #expect(elapsed >= Double(PhotoConverter.selfTimeoutSeconds) - 2.0, "Self-timeout fired too early (\(elapsed) s)")
    #expect(pipeOut.fileHandleForReading.readDataToEndOfFile().isEmpty)
    #expect(pipeErr.fileHandleForReading.readDataToEndOfFile().isEmpty)
    #expect(!FileManager.default.fileExists(atPath: outPhoto))
    #expect(!FileManager.default.fileExists(atPath: outThumb))
}

@Test(.timeLimit(.minutes(2))) func qualityFallbackTo70AndFailOverLimit() throws {
    let w = 640
    let h = 480
    let noisePNG = encodeFixture(image: makeNoiseImage(width: w, height: h), uti: "public.png", includeMetadata: false)

    let full = try PhotoConverter().convertData(noisePNG)
    let q82Size = full.photo.count

    let fallbackConverter = PhotoConverter(maxOutputBytes: q82Size - 1)
    let fallback = try fallbackConverter.convertData(noisePNG)
    #expect(fallback.photo.count < q82Size)
    assertCleanOutputJPEG(fallback.photo, maxSide: 1920)

    let tooSmallConverter = PhotoConverter(maxOutputBytes: fallback.photo.count - 1)
    #expect(throws: ConvertFailure.resultTooBig) {
        _ = try tooSmallConverter.convertData(noisePNG)
    }
}

@Test(.timeLimit(.minutes(2))) func rejectsTruncatedCutShortUnsupportedAndAnimatedInputs() throws {
    let converter = PhotoConverter()
    let img = makeGradientImage(width: 256, height: 256)

    let fullJPEG = encodeFixture(image: img, uti: "public.jpeg", includeMetadata: false, quality: 0.9)
    let fullPNG = encodeFixture(image: img, uti: "public.png", includeMetadata: false)
    let fullHEIC = encodeFixture(image: img, uti: "public.heic", includeMetadata: false)
    let webpURL = Bundle.module.url(forResource: "synthetic", withExtension: "webp", subdirectory: "Fixtures")!
    let fullWebP = try Data(contentsOf: webpURL)

    // Cut-short JPEG scan with a valid EOI marker appended (would decode partly blank without completeness check).
    let jb = [UInt8](fullJPEG)
    var sosIdx = 0
    for k in 0..<(jb.count - 1) where jb[k] == 0xFF && jb[k + 1] == 0xDA {
        sosIdx = k
        break
    }
    let jpegCutShortWithEOI = Data(jb[0..<(sosIdx + (jb.count - sosIdx) / 3)]) + Data([0xFF, 0xD9])

    // Cut-short PNG IDAT zlib stream (with valid CRC and IEND).
    var pngCutShortIDAT = Data(fullPNG.prefix(8))
    let pb = [UInt8](fullPNG)
    var pOff = 8
    while pOff + 12 <= pb.count {
        let len = Int((UInt32(pb[pOff]) << 24) | (UInt32(pb[pOff + 1]) << 16) | (UInt32(pb[pOff + 2]) << 8) | UInt32(pb[pOff + 3]))
        let type = String(decoding: pb[(pOff + 4)..<(pOff + 8)], as: UTF8.self)
        let payload = Data(pb[(pOff + 8)..<(pOff + 8 + len)])
        pngCutShortIDAT.append(makePNGChunk(type, type == "IDAT" ? Data(payload.prefix(payload.count / 3)) : payload))
        pOff += 12 + len
    }

    // PNG with valid zlib stream that ends early (half the required scanlines, valid CRC and IEND).
    let shortRowsPNG = makeMinimalPNG(width: 64, height: 64, bitDepth: 8, colorType: 2, zlibData: compressZlib(Data(count: 32 * (1 + 64 * 3))))

    // PNG with bad chunk CRC.
    var badCRCPNG = fullPNG
    badCRCPNG[badCRCPNG.count - 13] ^= 0xFF

    for (label, truncated) in [
        ("empty", Data()),
        ("jpeg-mid", Data(fullJPEG.prefix(fullJPEG.count / 2))),
        ("jpeg-no-eoi", Data(fullJPEG.dropLast(2))),
        ("jpeg-cut-short-with-eoi", jpegCutShortWithEOI),
        ("png-mid", Data(fullPNG.prefix(fullPNG.count / 2))),
        ("png-cut-short-idat-with-iend", pngCutShortIDAT),
        ("png-short-uncompressed-rows", shortRowsPNG),
        ("png-bad-crc", badCRCPNG),
        ("heic-mid", Data(fullHEIC.prefix(fullHEIC.count / 2))),
        ("webp-mid", Data(fullWebP.prefix(fullWebP.count / 2)))
    ] {
        #expect(throws: ConvertFailure.damaged, "Expected damaged for \(label)") {
            _ = try converter.convertData(truncated)
        }
    }

    // Unsupported formats: text, MP4 video header, TIFF, GIF, animated HEICS/APNG/WebP -> .unsupported
    let smallImg = makeQuadrantImage(width: 64, height: 48)
    let tiffData = encodeFixture(image: smallImg, uti: "public.tiff", includeMetadata: false)
    let gifBuf = NSMutableData()
    let gifDest = CGImageDestinationCreateWithData(gifBuf, "com.compuserve.gif" as CFString, 2, nil)!
    CGImageDestinationAddImage(gifDest, smallImg, nil)
    CGImageDestinationAddImage(gifDest, smallImg, nil)
    #expect(CGImageDestinationFinalize(gifDest))

    let mp4Header = Data([0x00, 0x00, 0x00, 0x18]) + Data("ftypisom".utf8) + Data([0, 0, 0, 1]) + Data("isommp41".utf8)

    let heicsBuf = NSMutableData()
    let heicsDest = CGImageDestinationCreateWithData(heicsBuf, "public.heics" as CFString, 2, nil)!
    CGImageDestinationAddImage(heicsDest, smallImg, nil)
    CGImageDestinationAddImage(heicsDest, smallImg, nil)
    #expect(CGImageDestinationFinalize(heicsDest))

    let apngBuf = NSMutableData()
    let apngDest = CGImageDestinationCreateWithData(apngBuf, "public.png" as CFString, 2, nil)!
    let apngProps = [kCGImagePropertyPNGDictionary: [kCGImagePropertyAPNGDelayTime: 0.1]] as CFDictionary
    CGImageDestinationAddImage(apngDest, smallImg, apngProps)
    CGImageDestinationAddImage(apngDest, smallImg, apngProps)
    #expect(CGImageDestinationFinalize(apngDest))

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

@Test(.timeLimit(.minutes(2))) func wrongExtensionDecidesByContentOnly() throws {
    let dir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: dir) }

    let heic = encodeFixture(image: makeQuadrantImage(width: 100, height: 80), uti: "public.heic", includeMetadata: true)
    let misnamedGood = dir.appendingPathComponent("secret-file-name.txt")
    try heic.write(to: misnamedGood)
    let outPhoto = dir.appendingPathComponent("photo.jpg")
    let outThumb = dir.appendingPathComponent("thumb.jpg")

    let okRes = try runCLI([misnamedGood.path, outPhoto.path, outThumb.path])
    #expect(okRes.status == 0)
    assertSilent(okRes, "misnamed good HEIC")
    assertCleanOutputJPEG(try Data(contentsOf: outPhoto), maxSide: 1920)
    assertCleanOutputJPEG(try Data(contentsOf: outThumb), maxSide: 480)

    let misnamedBad = dir.appendingPathComponent("looks-like-photo.jpg")
    try Data("<html>not a jpeg</html>".utf8).write(to: misnamedBad)
    let badPhoto = dir.appendingPathComponent("bad-photo.jpg")
    let badThumb = dir.appendingPathComponent("bad-thumb.jpg")

    let badRes = try runCLI([misnamedBad.path, badPhoto.path, badThumb.path])
    #expect(badRes.status == ConvertFailure.unsupported.exitCode)
    assertSilent(badRes, "misnamed text as jpg")
    #expect(!FileManager.default.fileExists(atPath: badPhoto.path))
    #expect(!FileManager.default.fileExists(atPath: badThumb.path))
}

@Test(.timeLimit(.minutes(2))) func outputSafetyCannotReadAndSelfTimeout() throws {
    let dir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: dir) }

    // Self-timeout helper arms ITIMER_REAL above the 30 s wrapper timeout.
    #expect(PhotoConverter.selfTimeoutSeconds > 30)
    PhotoConverter.installSelfTimeout(seconds: PhotoConverter.selfTimeoutSeconds)
    var timer = itimerval()
    #expect(getitimer(ITIMER_REAL, &timer) == 0)
    #expect(timer.it_value.tv_sec > 30)
    _ = Darwin.alarm(0)

    let inputPath = dir.appendingPathComponent("input-sensitive-name.heic")
    let inputData = encodeFixture(image: makeQuadrantImage(width: 200, height: 120), uti: "public.heic", includeMetadata: true)
    try inputData.write(to: inputPath)

    // 1. Normal success: outputs have exact mode 0600 and CLI prints nothing.
    let photo = dir.appendingPathComponent("ok-photo.jpg")
    let thumb = dir.appendingPathComponent("ok-thumb.jpg")
    let res = try runCLI([inputPath.path, photo.path, thumb.path])
    #expect(res.status == 0)
    assertSilent(res, "normal HEIC conversion")

    for p in [photo.path, thumb.path] {
        var st = stat()
        #expect(lstat(p, &st) == 0)
        #expect((st.st_mode & 0o7777) == 0o600, "Expected mode 0600 for \(p)")
    }

    // 2. Missing, unreadable, symlink, and directory inputs return cannotRead (exit 6).
    let missingRes = try runCLI([dir.appendingPathComponent("no-such-file.jpg").path, dir.appendingPathComponent("m-p.jpg").path, dir.appendingPathComponent("m-t.jpg").path])
    #expect(missingRes.status == ConvertFailure.cannotRead.exitCode)
    assertSilent(missingRes, "missing input")

    let unreadableInput = dir.appendingPathComponent("unreadable.heic")
    try inputData.write(to: unreadableInput)
    try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: unreadableInput.path)
    defer { try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: unreadableInput.path) }
    let unreadableRes = try runCLI([unreadableInput.path, dir.appendingPathComponent("u-p.jpg").path, dir.appendingPathComponent("u-t.jpg").path])
    #expect(unreadableRes.status == ConvertFailure.cannotRead.exitCode)
    assertSilent(unreadableRes, "unreadable input")

    let symInput = dir.appendingPathComponent("sym-input.heic")
    try FileManager.default.createSymbolicLink(at: symInput, withDestinationURL: inputPath)
    let symInRes = try runCLI([symInput.path, dir.appendingPathComponent("s-p.jpg").path, dir.appendingPathComponent("s-t.jpg").path])
    #expect(symInRes.status == ConvertFailure.cannotRead.exitCode)

    let dirInRes = try runCLI([dir.path, dir.appendingPathComponent("d-p.jpg").path, dir.appendingPathComponent("d-t.jpg").path])
    #expect(dirInRes.status == ConvertFailure.cannotRead.exitCode)

    // 3. Existing photo output: fails with cannotWrite (5), preserves existing file, creates no thumb.
    let existingPhoto = dir.appendingPathComponent("existing.jpg")
    let sentinel = Data("do-not-overwrite".utf8)
    try sentinel.write(to: existingPhoto)
    let freshThumb = dir.appendingPathComponent("should-not-exist-thumb.jpg")
    let existsRes = try runCLI([inputPath.path, existingPhoto.path, freshThumb.path])
    #expect(existsRes.status == ConvertFailure.cannotWrite.exitCode)
    #expect(try Data(contentsOf: existingPhoto) == sentinel)
    #expect(!FileManager.default.fileExists(atPath: freshThumb.path))

    // 4. Existing thumb output: fails with cannotWrite (5), cleans up newly created photo.
    let cleanupPhoto = dir.appendingPathComponent("must-be-cleaned-photo.jpg")
    let existingThumb = dir.appendingPathComponent("existing-thumb.jpg")
    try sentinel.write(to: existingThumb)
    let thumbExistsRes = try runCLI([inputPath.path, cleanupPhoto.path, existingThumb.path])
    #expect(thumbExistsRes.status == ConvertFailure.cannotWrite.exitCode)
    #expect(try Data(contentsOf: existingThumb) == sentinel)
    #expect(!FileManager.default.fileExists(atPath: cleanupPhoto.path), "Partial photo output must be removed on failure")

    // 5. Symlink output (dangling and live): fails with cannotWrite (5), never follows.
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

    // 6. Unwritable folder: fails with cannotWrite (5) and leaves nothing behind.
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

    // 7. Bad argument count -> usage (1), prints nothing.
    let usageRes = try runCLI([inputPath.path])
    #expect(usageRes.status == ConvertFailure.usage.exitCode)
    assertSilent(usageRes, "usage error")
}

@Test(.timeLimit(.minutes(2))) func converts48MegapixelHEICWithBoundedMemory() throws {
    let dir = try makeTempDir()
    defer { try? FileManager.default.removeItem(at: dir) }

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
    assertSilent(res, "48MP HEIC conversion")

    let peakMB = Double(res.maxRSS) / (1024.0 * 1024.0)
    print(String(format: "48MP HEIC conversion peak RSS: %.1f MiB", peakMB))
    #expect(peakMB < 512.0, "Peak RSS too high: \(peakMB) MiB")

    let photoData = try Data(contentsOf: outPhoto)
    let thumbData = try Data(contentsOf: outThumb)
    assertCleanOutputJPEG(photoData, maxSide: 1920)
    assertCleanOutputJPEG(thumbData, maxSide: 480)

    let pDim = jpegDimensions(photoData)
    let tDim = jpegDimensions(thumbData)
    #expect(pDim.width == 1440 && pDim.height == 1920)
    #expect(tDim.width == 360 && tDim.height == 480)
}
