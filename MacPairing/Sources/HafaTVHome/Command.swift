import Foundation
import HafaTVPairing
import HafaTVOperator

enum HomeError: Error {
    case usage, config, invalidProbePort, recordHome, apps, offline, child, journalBlocked, serviceRunning, tvOff, unfinishedAction
}

enum Command: Equatable {
    case pair(String?), record(NativeApp), recordHome, run, status, pause(Int), resume, validate
    case probe(outDir: String?, rehearse: Bool, resumeFile: String? = nil, fromStep: String? = nil, moreTime: Bool = false)

    static let validProbeStepCodes: [String] = ["1", "2", "3", "4", "5", "6", "G1", "G2", "8", "8b", "9", "7"]

    static func normalizeProbeStepCode(_ raw: String) -> String? {
        let lower = raw.lowercased()
        return validProbeStepCodes.first { $0.lowercased() == lower }
    }

    init(_ args: [String]) throws {
        if args.first == "probe" {
            var rest = Array(args.dropFirst())
            var outDir: String?
            var rehearse = false
            var resumeFile: String?
            var fromStep: String?
            var moreTime = false
            while !rest.isEmpty {
                let flag = rest.removeFirst()
                switch flag {
                case "--rehearse":
                    guard !rehearse else { throw HomeError.usage }
                    rehearse = true
                case "--more-time":
                    guard !moreTime else { throw HomeError.usage }
                    moreTime = true
                case "--out":
                    guard outDir == nil, !rest.isEmpty else { throw HomeError.usage }
                    let value = rest.removeFirst()
                    guard value.hasPrefix("/"), !value.utf8.contains(0) else { throw HomeError.usage }
                    outDir = value
                case "--resume":
                    guard resumeFile == nil, !rest.isEmpty else { throw HomeError.usage }
                    let value = rest.removeFirst()
                    guard value.hasPrefix("/"), !value.hasSuffix("/"), !value.utf8.contains(0) else { throw HomeError.usage }
                    resumeFile = value
                case "--from":
                    guard fromStep == nil, !rest.isEmpty else { throw HomeError.usage }
                    let value = rest.removeFirst()
                    guard let normalized = Self.normalizeProbeStepCode(value) else { throw HomeError.usage }
                    fromStep = normalized
                default:
                    throw HomeError.usage
                }
            }
            guard !(outDir != nil && resumeFile != nil) else { throw HomeError.usage }
            if moreTime { guard resumeFile != nil else { throw HomeError.usage } }
            guard rehearse || outDir != nil || resumeFile != nil else { throw HomeError.usage }
            self = .probe(outDir: outDir, rehearse: rehearse, resumeFile: resumeFile, fromStep: fromStep, moreTime: moreTime)
            return
        }
        switch args {
        case ["run"]: self = .run
        case ["status"]: self = .status
        case ["validate"]: self = .validate
        case ["pause"]: self = .pause(15)
        case ["resume"]: self = .resume
        case ["record-home"]: self = .recordHome
        case ["pair"]: self = .pair(nil)
        default:
            guard args.count == 2 else { throw HomeError.usage }
            let value = args[1]
            switch args[0] {
            case "pause":
                guard let n = Int(value), (1...1440).contains(n), String(n) == value else { throw HomeError.usage }
                self = .pause(n)
            case "record":
                guard let app = NativeApp.allCases.first(where: { $0.rawValue.lowercased() == value.lowercased() })
                else { throw HomeError.usage }
                self = .record(app)
            case "pair" where JellyfinSettings.privateIPv4(value): self = .pair(value)
            default: throw HomeError.usage
            }
        }
    }
}
