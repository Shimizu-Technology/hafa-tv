import Darwin
import Dispatch

@main
struct HafaPhotoConvertMain {
    static func main() {
        umask(0o077)
        PhotoConverter.silenceStandardStreams()
        PhotoConverter.installSelfTimeout()

        let args = CommandLine.arguments
        // hafa-photo-convert INPUT PHOTO THUMBNAIL, or --games INPUT and one path for each width.
        let games = args.count == 3 + PhotoConverter.gameWidths.count && args[1] == "--games"
        guard games || args.count == 4 else {
            exit(ConvertFailure.usage.exitCode)
        }
        let input = args[games ? 2 : 1]
        if input == "--input-fd" {
            // The parent holds the write end for the lifetime of this invocation.
            DispatchQueue.global().async {
                var byte: UInt8 = 0
                while Darwin.read(3, &byte, 1) < 0 && errno == EINTR {}
                Darwin._exit(1)
            }
        }
        do {
            if games {
                try PhotoConverter().convertForGames(inputPath: input, outputPaths: Array(args[3...]))
            } else {
                try PhotoConverter().convert(inputPath: input, photoPath: args[2], thumbPath: args[3])
            }
            exit(0)
        } catch {
            exit(error.exitCode)
        }
    }
}
