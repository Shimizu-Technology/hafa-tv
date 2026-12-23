import Darwin
import Dispatch

@main
struct HafaPhotoConvertMain {
    static func main() {
        umask(0o077)
        PhotoConverter.silenceStandardStreams()
        PhotoConverter.installSelfTimeout()

        let args = CommandLine.arguments
        guard args.count == 4 else {
            exit(ConvertFailure.usage.exitCode)
        }
        if args[1] == "--input-fd" {
            // The parent holds the write end for the lifetime of this invocation.
            DispatchQueue.global().async {
                var byte: UInt8 = 0
                while Darwin.read(3, &byte, 1) < 0 && errno == EINTR {}
                Darwin._exit(1)
            }
        }
        do {
            try PhotoConverter().convert(inputPath: args[1], photoPath: args[2], thumbPath: args[3])
            exit(0)
        } catch {
            exit(error.exitCode)
        }
    }
}
