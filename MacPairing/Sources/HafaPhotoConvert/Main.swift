import Darwin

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
        do {
            try PhotoConverter().convert(inputPath: args[1], photoPath: args[2], thumbPath: args[3])
            exit(0)
        } catch {
            exit(error.exitCode)
        }
    }
}
