import CoreGraphics
import Darwin
import Foundation
import ImageIO
import zlib

enum ConvertFailure: Error, Equatable, Sendable {
    case usage
    case unsupported
    case tooManyPixels
    case damaged
    case cannotWrite
    case cannotRead
    case resultTooBig

    var exitCode: Int32 {
        switch self {
        case .usage: return 1
        case .unsupported: return 2
        case .tooManyPixels: return 3
        case .damaged: return 4
        case .cannotWrite: return 5
        case .cannotRead: return 6
        case .resultTooBig: return 7
        }
    }
}

enum ImageFormat: Equatable, Sendable {
    case jpeg
    case heif
    case png
    case webp
}

struct JPEGSamplingFactor: Equatable, Sendable {
    let h: UInt8
    let v: UInt8
}

struct JPEGFrameInfo: Equatable, Sendable {
    let sofMarker: UInt8
    let precision: UInt8
    let samplingFactors: [JPEGSamplingFactor]

    /// ImageIO's subsampled full-stream completeness decode reports statusUnexpectedEOF on
    /// valid files with uncommon sampling (e.g. 4:1:1, 2x2/1x2/1x2, subsampled CMYK) or
    /// non-Huffman coding (e.g. arithmetic coding). Restrict the completeness check to
    /// 8-bit Huffman baseline/extended/progressive JPEGs with standard sampling factors.
    var supportsSubsampledCompletenessCheck: Bool {
        guard precision == 8,
              sofMarker == 0xC0 || sofMarker == 0xC1 || sofMarker == 0xC2 else {
            return false
        }
        switch samplingFactors.count {
        case 1:
            return samplingFactors[0] == JPEGSamplingFactor(h: 1, v: 1)
        case 3:
            let c0 = samplingFactors[0]
            let c1 = samplingFactors[1]
            let c2 = samplingFactors[2]
            guard c1 == JPEGSamplingFactor(h: 1, v: 1) && c2 == JPEGSamplingFactor(h: 1, v: 1) else {
                return false
            }
            return c0 == JPEGSamplingFactor(h: 1, v: 1) ||
                   c0 == JPEGSamplingFactor(h: 2, v: 1) ||
                   c0 == JPEGSamplingFactor(h: 1, v: 2) ||
                   c0 == JPEGSamplingFactor(h: 2, v: 2)
        case 4:
            return samplingFactors.allSatisfy { $0 == JPEGSamplingFactor(h: 1, v: 1) }
        default:
            return false
        }
    }

    /// Progressive JPEGs need a 1/4-size decode to detect cut-short AC scans that 1/8 misses.
    var completenessSubsampleFactor: Int {
        sofMarker == 0xC2 ? 4 : 8
    }
}

struct ConvertedPair: Sendable {
    let photo: Data
    let thumbnail: Data
    /// When the camera took it, such as "2019-06-14T15:42" on the camera's own clock. Never a file's date.
    let taken: String?
}

struct PhotoConverter: Sendable {
    typealias CandidateEncoder = @Sendable (CGImage, CGFloat) throws(ConvertFailure) -> Data

    static let maxPixels = 100_000_000
    static let maxPhotoSide = 1920
    static let maxThumbSide = 480
    /// Longest sides, smallest first. gamePhotoSides in games-photos.mjs has the same rule.
    static let gameSides = [12, 24, 48, 96, 1280]
    static let takenSuffix = ".taken"
    static let defaultMaxOutputBytes = 4 * 1024 * 1024
    static let primaryQuality: CGFloat = 0.82
    static let fallbackQuality: CGFloat = 0.70
    /// Slightly above the Node wrapper's 30 s limit so the tool terminates even if its parent is killed.
    static let selfTimeoutSeconds: UInt32 = 35

    let maxOutputBytes: Int
    private let candidateEncoder: CandidateEncoder

    init(
        maxOutputBytes: Int = PhotoConverter.defaultMaxOutputBytes,
        candidateEncoder: @escaping CandidateEncoder = PhotoConverter.encodeAndStripJPEG
    ) {
        self.maxOutputBytes = maxOutputBytes
        self.candidateEncoder = candidateEncoder
    }

    /// Redirects stdout and stderr to /dev/null so framework diagnostics never leak to the parent.
    static func silenceStandardStreams() {
        let devNull = Darwin.open("/dev/null", O_WRONLY)
        if devNull >= 0 {
            _ = Darwin.dup2(devNull, STDOUT_FILENO)
            _ = Darwin.dup2(devNull, STDERR_FILENO)
            if devNull > STDERR_FILENO {
                Darwin.close(devNull)
            }
        }
    }

    /// Arms a kernel-enforced SIGALRM timeout so the process exits even if its parent is SIGKILLed.
    @discardableResult
    static func installSelfTimeout(seconds: UInt32 = PhotoConverter.selfTimeoutSeconds) -> UInt32 {
        var mask = sigset_t()
        sigemptyset(&mask)
        sigaddset(&mask, SIGALRM)
        _ = sigprocmask(SIG_UNBLOCK, &mask, nil)
        _ = Darwin.signal(SIGALRM, SIG_DFL)
        return Darwin.alarm(seconds)
    }

    func convert(inputPath: String, photoPath: String, thumbPath: String) throws(ConvertFailure) {
        guard !photoPath.isEmpty, !thumbPath.isEmpty,
              !photoPath.utf8.contains(0), !thumbPath.utf8.contains(0),
              photoPath != thumbPath, photoPath != inputPath, thumbPath != inputPath else {
            throw .cannotWrite
        }

        let inputData = try readInputFile(inputPath)
        let pair = try convertData(inputData)
        try writeOutputs([(pair.photo, photoPath), (pair.thumbnail, thumbPath)])
        // Beside the photo rather than in it, and only if there is one. A control server from before this
        // removes the file with the folder, and one that finds none goes without a date.
        if let taken = pair.taken {
            try? writeOutputs([(Data(taken.utf8), photoPath + Self.takenSuffix)])
        }
    }

    func convertForGames(inputPath: String, outputPaths: [String]) throws(ConvertFailure) {
        guard outputPaths.count == Self.gameSides.count, Set(outputPaths + [inputPath]).count == outputPaths.count + 1,
              outputPaths.allSatisfy({ !$0.isEmpty && !$0.utf8.contains(0) }) else {
            throw .cannotWrite
        }
        let pictures = try convertDataForGames(try readInputFile(inputPath))
        try writeOutputs(zip(pictures, outputPaths).map { (data: $0, path: $1) })
    }

    /// The picture drawn again in each size. A smaller photo isn't enlarged, and below 288 pixels the first
    /// four shrink with it, so they stay blurred beside the last. Each is drawn from the next larger one, so
    /// it holds no more detail than its own pixels.
    func convertDataForGames(_ data: Data) throws(ConvertFailure) -> [Data] {
        let photo = try renderPhoto(data).image
        var previous = photo
        var pictures: [Data] = []
        let sharp = min(max(photo.width, photo.height), Self.gameSides[4])
        let full = 3 * Self.gameSides[3]
        for (step, fullSide) in Self.gameSides.enumerated().reversed() {
            let side = step == 4 ? sharp : max(1, fullSide * min(sharp, full) / full)
            let (width, height) = Self.fitDimensions(width: photo.width, height: photo.height, maxSide: side)
            if width != previous.width || height != previous.height {
                previous = try Self.renderSRGBOnBlack(previous, width: width, height: height)
            }
            pictures.insert(try encodeCleanJPEG(previous), at: 0)
        }
        return pictures
    }

    func convertData(_ data: Data) throws(ConvertFailure) -> ConvertedPair {
        let (photoImage, taken) = try renderPhoto(data)
        let (thumbW, thumbH) = Self.fitDimensions(
            width: photoImage.width,
            height: photoImage.height,
            maxSide: Self.maxThumbSide
        )
        let thumbImage: CGImage
        if thumbW == photoImage.width && thumbH == photoImage.height {
            thumbImage = photoImage
        } else {
            thumbImage = try Self.renderSRGBOnBlack(photoImage, width: thumbW, height: thumbH)
        }

        let photoData = try encodeCleanJPEG(photoImage)
        let thumbData = try encodeCleanJPEG(thumbImage)

        return ConvertedPair(photo: photoData, thumbnail: thumbData, taken: taken)
    }

    /// Checks the whole input, then draws it upright in sRGB on a new canvas of at most 1920 pixels a side.
    private func renderPhoto(_ data: Data) throws(ConvertFailure) -> (image: CGImage, taken: String?) {
        let (format, jpegFrame) = try Self.sniffAndValidateContainerWithDetails(data)

        let sourceOptions: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithData(data as CFData, sourceOptions as CFDictionary) else {
            throw .damaged
        }

        guard CGImageSourceGetStatus(source) == .statusComplete else {
            throw .damaged
        }

        guard let typeIdentifier = CGImageSourceGetType(source) as String? else {
            throw .damaged
        }

        try Self.verifyImageIOType(typeIdentifier, matches: format)

        let imageCount = CGImageSourceGetCount(source)
        if imageCount > 1 {
            throw .unsupported
        }
        guard imageCount == 1 else {
            throw .damaged
        }

        guard CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete else {
            throw .damaged
        }

        guard let props = CGImageSourceCopyPropertiesAtIndex(source, 0, sourceOptions as CFDictionary) as? [CFString: Any],
              let pixelWidth = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue,
              let pixelHeight = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue,
              pixelWidth > 0, pixelHeight > 0 else {
            throw .damaged
        }

        let (pixelCount, overflow) = pixelWidth.multipliedReportingOverflow(by: pixelHeight)
        if overflow || pixelCount > Self.maxPixels {
            throw .tooManyPixels
        }

        if format == .jpeg, let frame = jpegFrame, frame.supportsSubsampledCompletenessCheck {
            try Self.verifyCompleteJPEGDecode(data, subsampleFactor: frame.completenessSubsampleFactor)
        }

        let maxInputSide = max(pixelWidth, pixelHeight)
        let targetMaxSide = min(maxInputSide, Self.maxPhotoSide)

        let decodeOptions: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: targetMaxSide,
            kCGImageSourceShouldCacheImmediately: false
        ]

        guard let decoded = CGImageSourceCreateThumbnailAtIndex(source, 0, decodeOptions as CFDictionary),
              decoded.width > 0, decoded.height > 0 else {
            throw .damaged
        }

        let (photoW, photoH) = Self.fitDimensions(
            width: decoded.width,
            height: decoded.height,
            maxSide: targetMaxSide
        )
        let photoImage = try Self.renderSRGBOnBlack(decoded, width: photoW, height: photoH)

        guard CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete else {
            throw .damaged
        }

        return (photoImage, Self.cameraDate(props))
    }

    /// EXIF's DateTimeOriginal, or DateTimeDigitized when that is missing or no real day and time.
    /// The control server decides whether to believe it (a clock never set, or one that runs ahead).
    static func cameraDate(_ properties: [CFString: Any]) -> String? {
        guard let exif = properties[kCGImagePropertyExifDictionary] as? [CFString: Any] else { return nil }
        for key in [kCGImagePropertyExifDateTimeOriginal, kCGImagePropertyExifDateTimeDigitized] {
            if let text = exif[key] as? String, let date = dateAndTime(text) { return date }
        }
        return nil
    }

    /// "2019:06:14 15:42:10" becomes "2019-06-14T15:42".
    static func dateAndTime(_ text: String) -> String? {
        let characters = Array(text.utf8.prefix(16))
        guard characters.count == 16 else { return nil }
        for (index, character) in characters.enumerated() {
            let fits = switch index {
            case 4, 7: character == UInt8(ascii: ":") || character == UInt8(ascii: "-")
            case 10: character == UInt8(ascii: " ") || character == UInt8(ascii: "T")
            case 13: character == UInt8(ascii: ":")
            default: character >= UInt8(ascii: "0") && character <= UInt8(ascii: "9")
            }
            guard fits else { return nil }
        }
        let part = { (range: Range<Int>) in String(decoding: characters[range], as: UTF8.self) }
        let number = { (range: Range<Int>) in Int(part(range)) ?? 0 }
        let year = number(0..<4), month = number(5..<7), day = number(8..<10)
        guard year >= 1900, (1...12).contains(month), number(11..<13) < 24, number(14..<16) < 60 else { return nil }
        let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)
        let days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]
        guard (1...days).contains(day) else { return nil }
        return part(0..<4) + "-" + part(5..<7) + "-" + part(8..<10) + "T" + part(11..<13) + ":" + part(14..<16)
    }

    /// Forces a subsampled full-stream JPEG decode so truncated scan data fails as damaged
    /// (even when an EOI marker follows a cut-short scan) while keeping memory small.
    private static func verifyCompleteJPEGDecode(_ data: Data, subsampleFactor: Int) throws(ConvertFailure) {
        let ok = autoreleasepool { () -> Bool in
            let srcOpts: [CFString: Any] = [kCGImageSourceShouldCache: false]
            guard let src = CGImageSourceCreateWithData(data as CFData, srcOpts as CFDictionary) else {
                return false
            }
            let checkOpts: [CFString: Any] = [
                kCGImageSourceShouldCacheImmediately: true,
                kCGImageSourceSubsampleFactor: subsampleFactor
            ]
            guard let img = CGImageSourceCreateImageAtIndex(src, 0, checkOpts as CFDictionary),
                  img.width > 0, img.height > 0 else {
                return false
            }
            return CGImageSourceGetStatusAtIndex(src, 0) == .statusComplete
        }
        if !ok {
            throw .damaged
        }
    }

    static func fitDimensions(width: Int, height: Int, maxSide: Int) -> (Int, Int) {
        let longSide = max(width, height)
        if longSide <= maxSide {
            return (width, height)
        }
        let scale = Double(maxSide) / Double(longSide)
        if width >= height {
            return (maxSide, max(1, Int((Double(height) * scale).rounded())))
        } else {
            return (max(1, Int((Double(width) * scale).rounded())), maxSide)
        }
    }

    private static func renderSRGBOnBlack(_ image: CGImage, width: Int, height: Int) throws(ConvertFailure) -> CGImage {
        guard let srgb = CGColorSpace(name: CGColorSpace.sRGB),
              let ctx = CGContext(
                  data: nil,
                  width: width,
                  height: height,
                  bitsPerComponent: 8,
                  bytesPerRow: 0,
                  space: srgb,
                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
              ) else {
            throw .damaged
        }
        let rect = CGRect(x: 0, y: 0, width: width, height: height)
        ctx.setFillColor(red: 0, green: 0, blue: 0, alpha: 1)
        ctx.fill(rect)
        ctx.interpolationQuality = .high
        ctx.draw(image, in: rect)
        guard let output = ctx.makeImage() else {
            throw .damaged
        }
        return output
    }

    private func encodeCleanJPEG(_ image: CGImage) throws(ConvertFailure) -> Data {
        let primary = try candidateEncoder(image, Self.primaryQuality)
        guard Self.isValidOutputJPEG(primary) else {
            throw .damaged
        }
        if primary.count <= maxOutputBytes {
            return primary
        }
        let fallback = try candidateEncoder(image, Self.fallbackQuality)
        guard Self.isValidOutputJPEG(fallback) else {
            throw .damaged
        }
        if fallback.count <= maxOutputBytes {
            return fallback
        }
        throw .resultTooBig
    }

    static func encodeAndStripJPEG(_ image: CGImage, quality: CGFloat) throws(ConvertFailure) -> Data {
        let buffer = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(buffer, "public.jpeg" as CFString, 1, nil) else {
            throw .damaged
        }
        let options: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: quality
        ]
        CGImageDestinationAddImage(destination, image, options as CFDictionary)
        guard CGImageDestinationFinalize(destination) else {
            throw .damaged
        }
        return try stripDisallowedJPEGSegments(buffer as Data)
    }

    // MARK: - Single JPEG Walker (Input Validation, Output Stripping, Strict Output Verification)

    private enum JPEGWalkMode {
        /// Accepts valid first image followed by optional trailing data (gain maps, HDR, maker trailers).
        case input
        /// Strips any segment outside the converter's strict output allowlist and rejects trailing data.
        case stripForOutput
        /// Validates that every segment belongs to the strict output allowlist and nothing follows EOI.
        case strictOutput
    }

    private struct JPEGWalkResult {
        let data: Data
        let frame: JPEGFrameInfo
    }

    static func stripDisallowedJPEGSegments(_ data: Data) throws(ConvertFailure) -> Data {
        let result: Result<Data, ConvertFailure> = data.withUnsafeBytes { raw in
            do throws(ConvertFailure) {
                let walked = try walkJPEG(raw.bindMemory(to: UInt8.self), mode: .stripForOutput)
                return .success(walked.data)
            } catch {
                return .failure(error)
            }
        }
        return try result.get()
    }

    static func isValidOutputJPEG(_ data: Data) -> Bool {
        data.withUnsafeBytes { raw in
            (try? walkJPEG(raw.bindMemory(to: UInt8.self), mode: .strictOutput)) != nil
        }
    }

    static func isValidInputJPEG(_ data: Data) -> Bool {
        data.withUnsafeBytes { raw in
            (try? walkJPEG(raw.bindMemory(to: UInt8.self), mode: .input)) != nil
        }
    }

    static func inspectInputJPEGFrame(_ data: Data) -> JPEGFrameInfo? {
        data.withUnsafeBytes { raw in
            (try? walkJPEG(raw.bindMemory(to: UInt8.self), mode: .input))?.frame
        }
    }

    private static func walkJPEG(_ bytes: UnsafeBufferPointer<UInt8>, mode: JPEGWalkMode) throws(ConvertFailure) -> JPEGWalkResult {
        let count = bytes.count
        guard count >= 4, bytes[0] == 0xFF, bytes[1] == 0xD8 else {
            throw .damaged
        }

        let buildOutput = (mode == .stripForOutput)
        var out = Data()
        if buildOutput {
            out.reserveCapacity(count)
            out.append(0xFF)
            out.append(0xD8)
        }

        var i = 2
        var frameComponents: Set<UInt8>? = nil
        var frameInfo: JPEGFrameInfo? = nil
        var sawDQT = false
        var sawDHT = false
        var sawJFIF = false
        var scans = 0

        while i + 2 <= count {
            guard bytes[i] == 0xFF else { throw .damaged }
            let marker = bytes[i + 1]
            if marker == 0xFF {
                if mode == .strictOutput {
                    throw .damaged
                }
                i += 1
                continue
            }
            if marker == 0xD9 {
                guard scans > 0, let parsedFrame = frameInfo else { throw .damaged }
                if mode != .input && i + 2 != count {
                    throw .damaged
                }
                if buildOutput {
                    out.append(0xFF)
                    out.append(0xD9)
                }
                return JPEGWalkResult(data: out, frame: parsedFrame)
            }
            if marker == 0x00 || marker == 0x01 || marker == 0xD8 || (marker >= 0xD0 && marker <= 0xD7) {
                throw .damaged
            }

            guard i + 4 <= count else { throw .damaged }
            let length = (Int(bytes[i + 2]) << 8) | Int(bytes[i + 3])
            guard length >= 2, i + 2 + length <= count else { throw .damaged }
            let segmentEnd = i + 2 + length

            switch marker {
            case 0xDB: // DQT
                if mode != .input {
                    guard validateDQT(bytes, offset: i, segmentEnd: segmentEnd) else { throw .damaged }
                }
                sawDQT = true
                if buildOutput { out.append(contentsOf: bytes[i..<segmentEnd]) }

            case 0xC4: // DHT
                if mode != .input {
                    guard validateDHT(bytes, offset: i, segmentEnd: segmentEnd) else { throw .damaged }
                }
                sawDHT = true
                if buildOutput { out.append(contentsOf: bytes[i..<segmentEnd]) }

            case 0xDD: // DRI (ImageIO emits DRI length 4)
                if mode != .input {
                    guard length == 4 else { throw .damaged }
                }
                if buildOutput { out.append(contentsOf: bytes[i..<segmentEnd]) }

            case 0xC0...0xCF where marker != 0xC4 && marker != 0xC8 && marker != 0xCC: // SOF
                guard frameComponents == nil, length >= 11 else { throw .damaged }
                if mode != .input {
                    // Strict output allows baseline DCT (SOF0) only.
                    guard marker == 0xC0 else { throw .damaged }
                }
                let precision = bytes[i + 4]
                let height = (Int(bytes[i + 5]) << 8) | Int(bytes[i + 6])
                let width = (Int(bytes[i + 7]) << 8) | Int(bytes[i + 8])
                let components = Int(bytes[i + 9])
                guard height > 0, width > 0, components > 0, length == 8 + 3 * components else {
                    throw .damaged
                }
                if mode != .input {
                    guard precision == 8, components == 1 || components == 3 else { throw .damaged }
                }
                var ids = Set<UInt8>()
                var samplingFactors: [JPEGSamplingFactor] = []
                samplingFactors.reserveCapacity(components)
                for c in 0..<components {
                    let compOffset = i + 10 + 3 * c
                    ids.insert(bytes[compOffset])
                    let sampling = bytes[compOffset + 1]
                    let hFactor = sampling >> 4
                    let vFactor = sampling & 0x0F
                    samplingFactors.append(JPEGSamplingFactor(h: hFactor, v: vFactor))
                    if mode != .input {
                        let quantID = bytes[compOffset + 2]
                        guard hFactor >= 1 && hFactor <= 4 && vFactor >= 1 && vFactor <= 4 && quantID <= 3 else {
                            throw .damaged
                        }
                    }
                }
                guard ids.count == components else { throw .damaged }
                frameComponents = ids
                frameInfo = JPEGFrameInfo(sofMarker: marker, precision: precision, samplingFactors: samplingFactors)
                if buildOutput { out.append(contentsOf: bytes[i..<segmentEnd]) }

            case 0xDA: // SOS
                guard let frame = frameComponents, sawDQT else { throw .damaged }
                if mode != .input {
                    guard sawDHT else { throw .damaged }
                }
                let componentCount = Int(bytes[i + 4])
                guard componentCount > 0, componentCount <= 4, componentCount <= frame.count,
                      length == 6 + 2 * componentCount else {
                    throw .damaged
                }
                var named = Set<UInt8>()
                for c in 0..<componentCount {
                    let id = bytes[i + 5 + 2 * c]
                    guard frame.contains(id) else { throw .damaged }
                    named.insert(id)
                    if mode != .input {
                        let tdTa = bytes[i + 6 + 2 * c]
                        guard (tdTa >> 4) <= 3 && (tdTa & 0x0F) <= 3 else { throw .damaged }
                    }
                }
                guard named.count == componentCount else { throw .damaged }
                if mode != .input {
                    let ss = bytes[i + 5 + 2 * componentCount]
                    let se = bytes[i + 6 + 2 * componentCount]
                    let ahAl = bytes[i + 7 + 2 * componentCount]
                    guard ss == 0 && se == 63 && ahAl == 0 else { throw .damaged }
                }

                var j = segmentEnd
                var coded = 0
                while j < count {
                    if bytes[j] != 0xFF {
                        coded += 1
                        j += 1
                        continue
                    }
                    guard j + 1 < count else { throw .damaged }
                    let next = bytes[j + 1]
                    if next == 0x00 || (next >= 0xD0 && next <= 0xD7) {
                        coded += 1
                        j += 2
                        continue
                    }
                    if next == 0xFF {
                        j += 1
                        continue
                    }
                    break
                }
                guard coded > 0, j + 2 <= count else { throw .damaged }
                scans += 1
                if buildOutput {
                    out.append(contentsOf: bytes[i..<j])
                }
                i = j
                continue

            case 0xE0: // APP0 (strict output allows JFIF only, exact 16 bytes, no thumbnail)
                if mode == .input {
                    break
                }
                let validJFIF = !sawJFIF && scans == 0 && validateJFIFApp0(bytes, offset: i, length: length)
                if mode == .strictOutput {
                    guard validJFIF else { throw .damaged }
                }
                if validJFIF {
                    sawJFIF = true
                    if buildOutput { out.append(contentsOf: bytes[i..<segmentEnd]) }
                }

            default:
                // All other markers (APP1..APP15 including ICC APP2 and Adobe APP14, COM, DHP, EXP, DNL, DAC, etc.)
                // are accepted on input, stripped during output encoding, and refused on strict output checks.
                if mode == .strictOutput {
                    throw .damaged
                }
            }

            i = segmentEnd
        }

        throw .damaged
    }

    private static func validateJFIFApp0(_ bytes: UnsafeBufferPointer<UInt8>, offset: Int, length: Int) -> Bool {
        guard length == 16 else { return false }
        let p = offset + 4
        guard bytes[p] == 0x4A && bytes[p + 1] == 0x46 && bytes[p + 2] == 0x49 &&
              bytes[p + 3] == 0x46 && bytes[p + 4] == 0x00 else {
            return false
        }
        let major = bytes[p + 5]
        let minor = bytes[p + 6]
        let units = bytes[p + 7]
        let xDensity = (Int(bytes[p + 8]) << 8) | Int(bytes[p + 9])
        let yDensity = (Int(bytes[p + 10]) << 8) | Int(bytes[p + 11])
        let xThumb = bytes[p + 12]
        let yThumb = bytes[p + 13]
        return major == 1 && minor <= 2 && units <= 2 && xDensity >= 1 && yDensity >= 1 && xThumb == 0 && yThumb == 0
    }

    private static func validateDQT(_ bytes: UnsafeBufferPointer<UInt8>, offset: Int, segmentEnd: Int) -> Bool {
        var pos = offset + 4
        var tableCount = 0
        while pos < segmentEnd {
            let pqTq = bytes[pos]
            let pq = pqTq >> 4
            let tq = pqTq & 0x0F
            guard pq <= 1, tq <= 3 else { return false }
            let entryBytes = 1 + (pq == 0 ? 64 : 128)
            guard pos + entryBytes <= segmentEnd else { return false }
            pos += entryBytes
            tableCount += 1
        }
        return tableCount > 0 && pos == segmentEnd
    }

    private static func validateDHT(_ bytes: UnsafeBufferPointer<UInt8>, offset: Int, segmentEnd: Int) -> Bool {
        var pos = offset + 4
        var tableCount = 0
        while pos < segmentEnd {
            guard pos + 17 <= segmentEnd else { return false }
            let tcTh = bytes[pos]
            let tc = tcTh >> 4
            let th = tcTh & 0x0F
            guard tc <= 1, th <= 3 else { return false }
            var symbolCount = 0
            for k in 1...16 {
                symbolCount += Int(bytes[pos + k])
            }
            guard symbolCount <= 256, pos + 17 + symbolCount <= segmentEnd else { return false }
            pos += 17 + symbolCount
            tableCount += 1
        }
        return tableCount > 0 && pos == segmentEnd
    }

    private static func verifyImageIOType(_ uti: String, matches format: ImageFormat) throws(ConvertFailure) {
        switch format {
        case .jpeg:
            if uti != "public.jpeg" { throw .unsupported }
        case .heif:
            if uti == "public.heics" { throw .unsupported }
            if uti != "public.heic" && uti != "public.heif" { throw .unsupported }
        case .png:
            if uti != "public.png" { throw .unsupported }
        case .webp:
            if uti != "org.webmproject.webp" { throw .unsupported }
        }
    }

    // MARK: - Content Sniffing & Container Completeness Validation

    static func sniffAndValidateContainer(_ data: Data) throws(ConvertFailure) -> ImageFormat {
        try sniffAndValidateContainerWithDetails(data).format
    }

    private static func sniffAndValidateContainerWithDetails(_ data: Data) throws(ConvertFailure) -> (format: ImageFormat, jpegFrame: JPEGFrameInfo?) {
        guard !data.isEmpty else { throw .damaged }

        let result: Result<(ImageFormat, JPEGFrameInfo?), ConvertFailure> = data.withUnsafeBytes { raw in
            let bytes = raw.bindMemory(to: UInt8.self)
            let count = bytes.count

            // 1. JPEG: FF D8
            if count >= 2 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
                do throws(ConvertFailure) {
                    let walked = try walkJPEG(bytes, mode: .input)
                    return .success((.jpeg, walked.frame))
                } catch {
                    return .failure(error)
                }
            }

            // 2. PNG: 89 50 4E 47 0D 0A 1A 0A
            if count >= 8 &&
               bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47 &&
               bytes[4] == 0x0D && bytes[5] == 0x0A && bytes[6] == 0x1A && bytes[7] == 0x0A {
                do throws(ConvertFailure) { try validatePNG(bytes); return .success((.png, nil)) }
                catch { return .failure(error) }
            }

            // 3. WebP: RIFF .... WEBP
            if count >= 12 &&
               bytes[0] == 0x52 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x46 &&
               bytes[8] == 0x57 && bytes[9] == 0x45 && bytes[10] == 0x42 && bytes[11] == 0x50 {
                do throws(ConvertFailure) { try validateWebP(bytes); return .success((.webp, nil)) }
                catch { return .failure(error) }
            }

            // 4. ISO BMFF (HEIC/HEIF vs video/animated)
            if count >= 12 &&
               bytes[4] == 0x66 && bytes[5] == 0x74 && bytes[6] == 0x79 && bytes[7] == 0x70 {
                do throws(ConvertFailure) { try validateHEIF(bytes); return .success((.heif, nil)) }
                catch { return .failure(error) }
            }

            return .failure(.unsupported)
        }
        return try result.get()
    }

    private static func readUInt32BE(_ data: UnsafeBufferPointer<UInt8>, at offset: Int) -> UInt32 {
        (UInt32(data[offset]) << 24) |
        (UInt32(data[offset + 1]) << 16) |
        (UInt32(data[offset + 2]) << 8) |
        UInt32(data[offset + 3])
    }

    private static func readUInt32LE(_ data: UnsafeBufferPointer<UInt8>, at offset: Int) -> UInt32 {
        UInt32(data[offset]) |
        (UInt32(data[offset + 1]) << 8) |
        (UInt32(data[offset + 2]) << 16) |
        (UInt32(data[offset + 3]) << 24)
    }

    private static func fourCC(_ data: UnsafeBufferPointer<UInt8>, at offset: Int) -> UInt32 {
        readUInt32BE(data, at: offset)
    }

    private static func cc(_ s: StaticString) -> UInt32 {
        s.withUTF8Buffer { b in
            (UInt32(b[0]) << 24) | (UInt32(b[1]) << 16) | (UInt32(b[2]) << 8) | UInt32(b[3])
        }
    }

    private static func expectedPNGInflatedBytes(
        width: Int,
        height: Int,
        bitDepth: UInt8,
        colorType: UInt8,
        interlace: UInt8
    ) -> UInt64? {
        let channels: Int
        switch colorType {
        case 0: // Grayscale
            guard [1, 2, 4, 8, 16].contains(bitDepth) else { return nil }
            channels = 1
        case 2: // Truecolor RGB
            guard bitDepth == 8 || bitDepth == 16 else { return nil }
            channels = 3
        case 3: // Indexed palette
            guard [1, 2, 4, 8].contains(bitDepth) else { return nil }
            channels = 1
        case 4: // Grayscale + Alpha
            guard bitDepth == 8 || bitDepth == 16 else { return nil }
            channels = 2
        case 6: // RGBA
            guard bitDepth == 8 || bitDepth == 16 else { return nil }
            channels = 4
        default:
            return nil
        }

        let bitsPerPixel = UInt64(channels) * UInt64(bitDepth)
        if interlace == 0 {
            let rowBytes = 1 + (UInt64(width) * bitsPerPixel + 7) / 8
            let (total, overflow) = rowBytes.multipliedReportingOverflow(by: UInt64(height))
            return overflow ? nil : total
        } else if interlace == 1 {
            // Adam7 7-pass interlacing
            let xStart = [0, 4, 0, 2, 0, 1, 0]
            let xStep  = [8, 8, 4, 4, 2, 2, 1]
            let yStart = [0, 0, 4, 0, 2, 0, 1]
            let yStep  = [8, 8, 8, 4, 4, 2, 2]
            var total: UInt64 = 0
            for pass in 0..<7 {
                if width <= xStart[pass] || height <= yStart[pass] { continue }
                let passW = (width - xStart[pass] + xStep[pass] - 1) / xStep[pass]
                let passH = (height - yStart[pass] + yStep[pass] - 1) / yStep[pass]
                let rowBytes = 1 + (UInt64(passW) * bitsPerPixel + 7) / 8
                let (passBytes, mulOverflow) = rowBytes.multipliedReportingOverflow(by: UInt64(passH))
                if mulOverflow { return nil }
                let (nextTotal, addOverflow) = total.addingReportingOverflow(passBytes)
                if addOverflow { return nil }
                total = nextTotal
            }
            return total
        }
        return nil
    }

    private static func validatePNG(_ data: UnsafeBufferPointer<UInt8>) throws(ConvertFailure) {
        let count = data.count
        guard let base = data.baseAddress else { throw .damaged }
        var offset = 8
        var sawIHDR = false
        var sawIDAT = false
        var endedIDAT = false
        var sawIEND = false
        var expectedInflated: UInt64 = 0

        var stream = z_stream()
        var inflateReady = false
        var hasCompleteImageData = false
        var totalInflated: UInt64 = 0
        var scratch = [UInt8](repeating: 0, count: 32 * 1024)

        defer {
            if inflateReady {
                inflateEnd(&stream)
            }
        }

        while offset < count {
            guard offset + 12 <= count else { throw .damaged }
            let length32 = readUInt32BE(data, at: offset)
            guard length32 <= 0x7FFF_FFFF else { throw .damaged }
            let length = Int(length32)
            let type = fourCC(data, at: offset + 4)
            let payloadStart = offset + 8
            let (chunkEnd, overflow) = payloadStart.addingReportingOverflow(length + 4)
            guard !overflow, chunkEnd <= count else { throw .damaged }

            // Verify CRC-32 on critical chunks (uppercase first letter, bit 5 == 0).
            // Ancillary chunks (e.g. tEXt) with bad CRCs are ignored by ImageIO and must still convert.
            let isCriticalChunk = (data[offset + 4] & 0x20) == 0
            if isCriticalChunk {
                let storedCRC = readUInt32BE(data, at: payloadStart + length)
                let computedCRC = UInt32(truncatingIfNeeded: zlib.crc32(0, base.advanced(by: offset + 4), uInt(4 + length)))
                guard storedCRC == computedCRC else { throw .damaged }
            }

            if !sawIHDR {
                guard type == cc("IHDR"), length == 13 else { throw .damaged }
                let width = Int(readUInt32BE(data, at: payloadStart))
                let height = Int(readUInt32BE(data, at: payloadStart + 4))
                let bitDepth = data[payloadStart + 8]
                let colorType = data[payloadStart + 9]
                let compression = data[payloadStart + 10]
                let filter = data[payloadStart + 11]
                let interlace = data[payloadStart + 12]
                guard width > 0, height > 0, compression == 0, filter == 0 else { throw .damaged }

                // Enforce the pixel ceiling before inflating any IDAT data.
                let (pixelCount, pixelOverflow) = width.multipliedReportingOverflow(by: height)
                if pixelOverflow || pixelCount > Self.maxPixels {
                    throw .tooManyPixels
                }

                guard let expected = expectedPNGInflatedBytes(
                    width: width,
                    height: height,
                    bitDepth: bitDepth,
                    colorType: colorType,
                    interlace: interlace
                ) else {
                    throw .damaged
                }
                expectedInflated = expected
                sawIHDR = true
            } else if type == cc("IDAT") {
                if endedIDAT {
                    if !hasCompleteImageData { throw .damaged }
                } else {
                    sawIDAT = true
                    if !hasCompleteImageData {
                        if !inflateReady {
                            let rc = inflateInit_(&stream, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
                            guard rc == Z_OK else { throw .damaged }
                            inflateReady = true
                        }
                        if length > 0 {
                            stream.next_in = UnsafeMutablePointer<Bytef>(mutating: base.advanced(by: payloadStart))
                            stream.avail_in = uInt(length)
                            while stream.avail_in > 0 && !hasCompleteImageData {
                                let rc: Int32 = scratch.withUnsafeMutableBufferPointer { outBuf in
                                    stream.next_out = outBuf.baseAddress
                                    stream.avail_out = uInt(outBuf.count)
                                    let r = zlib.inflate(&stream, Z_NO_FLUSH)
                                    let produced = UInt64(outBuf.count - Int(stream.avail_out))
                                    totalInflated &+= produced
                                    return r
                                }
                                if rc == Z_STREAM_END {
                                    guard totalInflated >= expectedInflated else { throw .damaged }
                                    hasCompleteImageData = true
                                    break
                                }
                                if rc == Z_OK || rc == Z_BUF_ERROR {
                                    if totalInflated > expectedInflated {
                                        // All picture scanlines are complete; stop inflating extra trailing data.
                                        hasCompleteImageData = true
                                        break
                                    }
                                    if stream.avail_in == 0 { break }
                                    continue
                                }
                                throw .damaged
                            }
                        }
                    }
                }
            } else if type == cc("acTL") {
                guard length == 8 else { throw .damaged }
                let numFrames = readUInt32BE(data, at: payloadStart)
                if numFrames > 1 { throw .unsupported }
            } else if type == cc("IEND") {
                guard length == 0 else { throw .damaged }
                sawIEND = true
                break
            } else if sawIDAT {
                endedIDAT = true
            }
            offset = chunkEnd
        }

        guard sawIHDR, sawIDAT, sawIEND, hasCompleteImageData else {
            throw .damaged
        }
    }

    private static func validateWebP(_ data: UnsafeBufferPointer<UInt8>) throws(ConvertFailure) {
        let count = data.count
        let riffSize = UInt64(readUInt32LE(data, at: 4))
        guard riffSize >= 4, riffSize + 8 <= UInt64(count) else { throw .damaged }
        let riffEnd = Int(riffSize + 8)

        var offset = 12
        var sawImage = false
        var anmfCount = 0

        while offset < riffEnd {
            guard offset + 8 <= riffEnd else { throw .damaged }
            let type = fourCC(data, at: offset)
            let chunkSize = UInt64(readUInt32LE(data, at: offset + 4))
            let paddedSize = chunkSize + (chunkSize & 1)
            let payloadStart = offset + 8
            guard UInt64(payloadStart) + chunkSize <= UInt64(riffEnd) else { throw .damaged }
            let nextOffset = min(riffEnd, payloadStart + Int(paddedSize))

            if type == cc("VP8X") {
                guard chunkSize >= 10 else { throw .damaged }
                let flags = data[payloadStart]
                if (flags & 0x02) != 0 {
                    throw .unsupported
                }
            } else if type == cc("ANIM") {
                throw .unsupported
            } else if type == cc("ANMF") {
                anmfCount += 1
                if anmfCount > 1 { throw .unsupported }
                sawImage = true
            } else if type == cc("VP8 ") || type == cc("VP8L") {
                sawImage = true
            }
            offset = nextOffset
        }

        guard sawImage else { throw .damaged }
    }

    private static func validateHEIF(_ data: UnsafeBufferPointer<UInt8>) throws(ConvertFailure) {
        let count = data.count
        guard count >= 16 else { throw .damaged }

        let firstSize32 = readUInt32BE(data, at: 0)
        guard firstSize32 >= 16, Int(firstSize32) <= count else { throw .damaged }
        let ftypSize = Int(firstSize32)

        let majorBrand = fourCC(data, at: 8)
        var compatibleBrands: [UInt32] = []
        var brandPos = 16
        while brandPos + 4 <= ftypSize {
            compatibleBrands.append(fourCC(data, at: brandPos))
            brandPos += 4
        }

        let animatedBrands: Set<UInt32> = [cc("msf1"), cc("avis")]
        if animatedBrands.contains(majorBrand) || compatibleBrands.contains(cc("msf1")) || compatibleBrands.contains(cc("avis")) {
            throw .unsupported
        }

        let stillHEIFBrands: Set<UInt32> = [
            cc("heic"), cc("heix"), cc("mif1"), cc("heim"), cc("heis"), cc("hevm"), cc("hevs")
        ]
        guard stillHEIFBrands.contains(majorBrand) else {
            throw .unsupported
        }

        // Walk all top-level boxes to catch truncated files.
        var offset = 0
        var sawMeta = false
        while offset < count {
            guard offset + 8 <= count else { throw .damaged }
            let size32 = readUInt32BE(data, at: offset)
            let boxType = fourCC(data, at: offset + 4)
            let boxSize: Int
            if size32 == 0 {
                boxSize = count - offset
            } else if size32 == 1 {
                guard offset + 16 <= count else { throw .damaged }
                let hi = UInt64(readUInt32BE(data, at: offset + 8))
                let lo = UInt64(readUInt32BE(data, at: offset + 12))
                let size64 = (hi << 32) | lo
                guard size64 >= 16, size64 <= UInt64(count - offset) else { throw .damaged }
                boxSize = Int(size64)
            } else if size32 < 8 {
                throw .damaged
            } else {
                guard Int(size32) <= count - offset else { throw .damaged }
                boxSize = Int(size32)
            }

            if boxType == cc("meta") {
                sawMeta = true
            }
            offset += boxSize
        }

        guard sawMeta else { throw .damaged }
    }

    // MARK: - Safe File I/O

    private func readInputFile(_ path: String) throws(ConvertFailure) -> Data {
        guard !path.isEmpty, !path.utf8.contains(0) else { throw .cannotRead }
        let fd = path == "--input-fd" ? STDIN_FILENO :
            Darwin.open(path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw .cannotRead }
        defer { Darwin.close(fd) }

        var st = stat()
        guard fstat(fd, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG else {
            throw .cannotRead
        }
        guard st.st_size > 0 else {
            throw .damaged
        }
        let size = Int(st.st_size)

        guard let mapped = mmap(nil, size, PROT_READ, MAP_PRIVATE, fd, 0), mapped != MAP_FAILED else {
            throw .cannotRead
        }
        return Data(bytesNoCopy: mapped, count: size, deallocator: .custom({ ptr, length in
            munmap(ptr, length)
        }))
    }

    /// Creates every file before writing any of them, and leaves none behind if one fails.
    private func writeOutputs(_ outputs: [(data: Data, path: String)]) throws(ConvertFailure) {
        var descriptors: [Int32] = []
        do {
            for (_, path) in outputs {
                let fd = Darwin.open(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
                guard fd >= 0 else { throw ConvertFailure.cannotWrite }
                descriptors.append(fd)
                guard fchmod(fd, 0o600) == 0 else { throw ConvertFailure.cannotWrite }
            }
            for index in outputs.indices {
                try Self.writeAllAndSync(outputs[index].data, to: &descriptors[index])
            }
        } catch {
            for (index, fd) in descriptors.enumerated() {
                if fd >= 0 { Darwin.close(fd) }
                Darwin.unlink(outputs[index].path)
            }
            throw .cannotWrite
        }
    }

    private static func writeAllAndSync(_ data: Data, to fd: inout Int32) throws(ConvertFailure) {
        let descriptor = fd
        let writeOK = data.withUnsafeBytes { raw -> Bool in
            guard let base = raw.baseAddress else { return true }
            var written = 0
            while written < raw.count {
                let n = Darwin.write(descriptor, base.advanced(by: written), raw.count - written)
                if n > 0 {
                    written += n
                } else if n < 0 && errno == EINTR {
                    continue
                } else {
                    return false
                }
            }
            return true
        }
        guard writeOK else { throw .cannotWrite }
        guard fsync(descriptor) == 0 else { throw .cannotWrite }
        fd = -1
        guard Darwin.close(descriptor) == 0 else { throw .cannotWrite }
    }
}
