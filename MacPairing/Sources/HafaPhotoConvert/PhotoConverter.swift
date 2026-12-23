import CoreGraphics
import Darwin
import Foundation
import ImageIO

enum ConvertFailure: Error, Equatable, Sendable {
    case usage
    case unsupported
    case tooLarge
    case damaged
    case cannotWrite

    var exitCode: Int32 {
        switch self {
        case .usage: return 1
        case .unsupported: return 2
        case .tooLarge: return 3
        case .damaged: return 4
        case .cannotWrite: return 5
        }
    }
}

enum ImageFormat: Equatable, Sendable {
    case jpeg
    case heif
    case png
    case webp
}

struct ConvertedPair: Sendable {
    let photo: Data
    let thumbnail: Data
}

struct PhotoConverter: Sendable {
    static let maxPixels = 100_000_000
    static let maxPhotoSide = 1920
    static let maxThumbSide = 480
    static let defaultMaxOutputBytes = 4 * 1024 * 1024
    static let primaryQuality: CGFloat = 0.82
    static let fallbackQuality: CGFloat = 0.70

    let maxOutputBytes: Int

    init(maxOutputBytes: Int = PhotoConverter.defaultMaxOutputBytes) {
        self.maxOutputBytes = maxOutputBytes
    }

    func convert(inputPath: String, photoPath: String, thumbPath: String) throws(ConvertFailure) {
        guard !photoPath.isEmpty, !thumbPath.isEmpty,
              !photoPath.utf8.contains(0), !thumbPath.utf8.contains(0),
              photoPath != thumbPath, photoPath != inputPath, thumbPath != inputPath else {
            throw .cannotWrite
        }

        let inputData = try readInputFile(inputPath)
        let pair = try convertData(inputData)
        try writeOutputs(photo: pair.photo, photoPath: photoPath, thumb: pair.thumbnail, thumbPath: thumbPath)
    }

    func convertData(_ data: Data) throws(ConvertFailure) -> ConvertedPair {
        let format = try Self.sniffAndValidateContainer(data)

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
            throw .tooLarge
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

        let (thumbW, thumbH) = Self.fitDimensions(
            width: photoW,
            height: photoH,
            maxSide: Self.maxThumbSide
        )
        let thumbImage: CGImage
        if thumbW == photoW && thumbH == photoH {
            thumbImage = photoImage
        } else {
            thumbImage = try Self.renderSRGBOnBlack(photoImage, width: thumbW, height: thumbH)
        }

        let photoData = try encodeCleanJPEG(photoImage)
        let thumbData = try encodeCleanJPEG(thumbImage)

        return ConvertedPair(photo: photoData, thumbnail: thumbData)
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
        let primary = try Self.encodeAndStripJPEG(image, quality: Self.primaryQuality)
        if primary.count <= maxOutputBytes {
            return primary
        }
        let fallback = try Self.encodeAndStripJPEG(image, quality: Self.fallbackQuality)
        if fallback.count <= maxOutputBytes {
            return fallback
        }
        throw .tooLarge
    }

    private static func encodeAndStripJPEG(_ image: CGImage, quality: CGFloat) throws(ConvertFailure) -> Data {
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
        let stripped = try stripDisallowedJPEGSegments(buffer as Data)
        guard isValidJPEG(stripped) else {
            throw .damaged
        }
        return stripped
    }

    /// Keeps only SOI, clean JFIF APP0 (no thumbnail), valid ICC_PROFILE APP2,
    /// valid Adobe APP14, structural/coding markers (SOF, DHT, DAC, DQT, DNL, DRI, DHP, EXP, SOS + scan data), and EOI.
    /// Removes APP1 (EXIF/XMP), APP13 (IPTC/Photoshop), COM, and all other metadata segments.
    static func stripDisallowedJPEGSegments(_ data: Data) throws(ConvertFailure) -> Data {
        let bytes = [UInt8](data)
        let count = bytes.count
        guard count >= 4, bytes[0] == 0xFF, bytes[1] == 0xD8 else {
            throw .damaged
        }

        var out = Data()
        out.reserveCapacity(count)
        out.append(0xFF)
        out.append(0xD8)

        var i = 2
        var sawEOI = false
        while i + 2 <= count {
            guard bytes[i] == 0xFF else { throw .damaged }
            let marker = bytes[i + 1]
            if marker == 0xFF {
                i += 1
                continue
            }
            if marker == 0xD9 {
                out.append(0xFF)
                out.append(0xD9)
                sawEOI = true
                break
            }
            if marker == 0x00 || marker == 0x01 || marker == 0xD8 || (marker >= 0xD0 && marker <= 0xD7) {
                throw .damaged
            }
            guard i + 4 <= count else { throw .damaged }
            let length = (Int(bytes[i + 2]) << 8) | Int(bytes[i + 3])
            guard length >= 2, i + 2 + length <= count else { throw .damaged }

            let segmentEnd = i + 2 + length
            if marker == 0xDA {
                var j = segmentEnd
                while j < count {
                    if bytes[j] != 0xFF {
                        j += 1
                        continue
                    }
                    guard j + 1 < count else { throw .damaged }
                    let next = bytes[j + 1]
                    if next == 0x00 || (next >= 0xD0 && next <= 0xD7) {
                        j += 2
                        continue
                    }
                    if next == 0xFF {
                        j += 1
                        continue
                    }
                    break
                }
                guard j + 2 <= count else { throw .damaged }
                out.append(contentsOf: bytes[i..<j])
                i = j
                continue
            }

            if isAllowedJPEGSegment(marker: marker, bytes: bytes, offset: i, length: length) {
                out.append(contentsOf: bytes[i..<segmentEnd])
            }
            i = segmentEnd
        }

        guard sawEOI else { throw .damaged }
        return out
    }

    private static func isAllowedJPEGSegment(marker: UInt8, bytes: [UInt8], offset: Int, length: Int) -> Bool {
        // Coding & frame structural markers
        if (marker >= 0xC0 && marker <= 0xCF && marker != 0xC8) ||
           marker == 0xDB || marker == 0xDC || marker == 0xDD || marker == 0xDE || marker == 0xDF {
            return true
        }
        // APP0: JFIF only, exact 16-byte header with zero thumbnail dimensions
        if marker == 0xE0 {
            guard length == 16 else { return false }
            let p = offset + 4
            return bytes[p] == 0x4A && bytes[p + 1] == 0x46 && bytes[p + 2] == 0x49 &&
                   bytes[p + 3] == 0x46 && bytes[p + 4] == 0x00 &&
                   bytes[p + 12] == 0 && bytes[p + 13] == 0
        }
        // APP2: ICC_PROFILE\0 only
        if marker == 0xE2 {
            guard length > 16 else { return false }
            let p = offset + 4
            let prefix: [UInt8] = [0x49, 0x43, 0x43, 0x5F, 0x50, 0x52, 0x4F, 0x46, 0x49, 0x4C, 0x45, 0x00]
            for k in 0..<prefix.count {
                if bytes[p + k] != prefix[k] { return false }
            }
            let seq = bytes[p + 12]
            let total = bytes[p + 13]
            return seq >= 1 && total >= 1 && seq <= total
        }
        // APP14: Adobe only (12-byte payload)
        if marker == 0xEE {
            guard length == 14 else { return false }
            let p = offset + 4
            return bytes[p] == 0x41 && bytes[p + 1] == 0x64 && bytes[p + 2] == 0x6F &&
                   bytes[p + 3] == 0x62 && bytes[p + 4] == 0x65
        }
        return false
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
        guard !data.isEmpty else { throw .damaged }

        let result: Result<ImageFormat, ConvertFailure> = data.withUnsafeBytes { raw in
            let bytes = raw.bindMemory(to: UInt8.self)
            let count = bytes.count

            // 1. JPEG: FF D8
            if count >= 2 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
                return isValidJPEG(bytes) ? .success(.jpeg) : .failure(.damaged)
            }

            // 2. PNG: 89 50 4E 47 0D 0A 1A 0A
            if count >= 8 &&
               bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47 &&
               bytes[4] == 0x0D && bytes[5] == 0x0A && bytes[6] == 0x1A && bytes[7] == 0x0A {
                do throws(ConvertFailure) { try validatePNG(bytes); return .success(.png) }
                catch { return .failure(error) }
            }

            // 3. WebP: RIFF .... WEBP
            if count >= 12 &&
               bytes[0] == 0x52 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x46 &&
               bytes[8] == 0x57 && bytes[9] == 0x45 && bytes[10] == 0x42 && bytes[11] == 0x50 {
                do throws(ConvertFailure) { try validateWebP(bytes); return .success(.webp) }
                catch { return .failure(error) }
            }

            // 4. ISO BMFF (HEIC/HEIF vs video/animated)
            if count >= 12 &&
               bytes[4] == 0x66 && bytes[5] == 0x74 && bytes[6] == 0x79 && bytes[7] == 0x70 {
                do throws(ConvertFailure) { try validateHEIF(bytes); return .success(.heif) }
                catch { return .failure(error) }
            }

            return .failure(.unsupported)
        }
        return try result.get()
    }

    static func isValidJPEG(_ data: Data) -> Bool {
        data.withUnsafeBytes { raw in
            isValidJPEG(raw.bindMemory(to: UInt8.self))
        }
    }

    private static func isValidJPEG(_ data: UnsafeBufferPointer<UInt8>) -> Bool {
        guard data.count >= 128, data[0] == 0xFF, data[1] == 0xD8 else { return false }
        var end = data.count
        while end > 2 && data[end - 1] == 0 { end -= 1 }
        var i = 2
        var frameComponents: Set<UInt8>? = nil
        var sawTables = false
        var scans = 0

        while i + 2 <= end {
            guard data[i] == 0xFF else { return false }
            let marker = data[i + 1]
            if marker == 0xFF { i += 1; continue }
            if marker == 0xD9 { return scans > 0 && i + 2 == end }
            if marker == 0x00 || marker == 0x01 || marker == 0xD8 || (marker >= 0xD0 && marker <= 0xD7) {
                return false
            }
            guard i + 4 <= end else { return false }
            let length = (Int(data[i + 2]) << 8) | Int(data[i + 3])
            guard length >= 2, i + 2 + length <= end else { return false }

            if marker == 0xDB { sawTables = true }
            if marker >= 0xC0 && marker <= 0xCF && marker != 0xC4 && marker != 0xC8 && marker != 0xCC {
                guard frameComponents == nil, length >= 11 else { return false }
                let height = (Int(data[i + 5]) << 8) | Int(data[i + 6])
                let width = (Int(data[i + 7]) << 8) | Int(data[i + 8])
                let components = Int(data[i + 9])
                guard height > 0, width > 0, components > 0, length == 8 + 3 * components else { return false }
                var ids = Set<UInt8>()
                for c in 0..<components {
                    ids.insert(data[i + 10 + 3 * c])
                }
                guard ids.count == components else { return false }
                frameComponents = ids
            }
            if marker == 0xDA {
                guard let frame = frameComponents, sawTables else { return false }
                let componentCount = Int(data[i + 4])
                guard componentCount > 0, componentCount <= 4, componentCount <= frame.count,
                      length == 6 + 2 * componentCount else { return false }
                var named = Set<UInt8>()
                for c in 0..<componentCount {
                    let id = data[i + 5 + 2 * c]
                    guard frame.contains(id) else { return false }
                    named.insert(id)
                }
                guard named.count == componentCount else { return false }

                var j = i + 2 + length
                var coded = 0
                while j < end {
                    if data[j] != 0xFF { coded += 1; j += 1; continue }
                    guard j + 1 < end else { return false }
                    let next = data[j + 1]
                    if next == 0x00 || (next >= 0xD0 && next <= 0xD7) { coded += 1; j += 2; continue }
                    if next == 0xFF { j += 1; continue }
                    break
                }
                guard coded > 0, j + 2 <= end else { return false }
                scans += 1
                i = j
                continue
            }
            i += 2 + length
        }
        return false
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

    private static func validatePNG(_ data: UnsafeBufferPointer<UInt8>) throws(ConvertFailure) {
        let count = data.count
        var offset = 8
        var sawIHDR = false
        var sawIDAT = false
        var sawIEND = false

        while offset < count {
            guard offset + 12 <= count else { throw .damaged }
            let length32 = readUInt32BE(data, at: offset)
            guard length32 <= 0x7FFF_FFFF else { throw .damaged }
            let length = Int(length32)
            let type = fourCC(data, at: offset + 4)
            let payloadStart = offset + 8
            let (chunkEnd, overflow) = payloadStart.addingReportingOverflow(length + 4)
            guard !overflow, chunkEnd <= count else { throw .damaged }

            if !sawIHDR {
                guard type == cc("IHDR"), length == 13 else { throw .damaged }
                sawIHDR = true
            } else if type == cc("IDAT") {
                sawIDAT = true
            } else if type == cc("acTL") {
                guard length == 8 else { throw .damaged }
                let numFrames = readUInt32BE(data, at: payloadStart)
                if numFrames > 1 { throw .unsupported }
            } else if type == cc("IEND") {
                guard length == 0 else { throw .damaged }
                sawIEND = true
                break
            }
            offset = chunkEnd
        }

        guard sawIHDR, sawIDAT, sawIEND else { throw .damaged }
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
        guard !path.isEmpty, !path.utf8.contains(0) else { throw .damaged }
        let fd = Darwin.open(path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw .damaged }
        defer { Darwin.close(fd) }

        var st = stat()
        guard fstat(fd, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG else {
            throw .damaged
        }
        guard st.st_size > 0 else {
            throw .damaged
        }
        let size = Int(st.st_size)

        guard let mapped = mmap(nil, size, PROT_READ, MAP_PRIVATE, fd, 0), mapped != MAP_FAILED else {
            throw .damaged
        }
        return Data(bytesNoCopy: mapped, count: size, deallocator: .custom({ ptr, length in
            munmap(ptr, length)
        }))
    }

    private func writeOutputs(photo: Data, photoPath: String, thumb: Data, thumbPath: String) throws(ConvertFailure) {
        var photoFD = Darwin.open(photoPath, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard photoFD >= 0 else { throw .cannotWrite }

        guard fchmod(photoFD, 0o600) == 0 else {
            Darwin.close(photoFD)
            Darwin.unlink(photoPath)
            throw .cannotWrite
        }

        var thumbFD = Darwin.open(thumbPath, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard thumbFD >= 0 else {
            Darwin.close(photoFD)
            Darwin.unlink(photoPath)
            throw .cannotWrite
        }

        guard fchmod(thumbFD, 0o600) == 0 else {
            Darwin.close(thumbFD)
            Darwin.close(photoFD)
            Darwin.unlink(thumbPath)
            Darwin.unlink(photoPath)
            throw .cannotWrite
        }

        do {
            try Self.writeAllAndSync(photo, to: &photoFD)
            try Self.writeAllAndSync(thumb, to: &thumbFD)
        } catch {
            if photoFD >= 0 { Darwin.close(photoFD) }
            if thumbFD >= 0 { Darwin.close(thumbFD) }
            Darwin.unlink(thumbPath)
            Darwin.unlink(photoPath)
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
