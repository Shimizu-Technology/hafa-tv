import Foundation
import HafaTVPairing
import HafaTVOperator

enum HomeError: Error {
    case usage, config, recordHome, apps, moreApps, offline, child, journalBlocked, interfaceReview, interfaceDown, addressChanged
}

enum Command: Equatable {
    case pair(String?), record(NativeApp), recordHome, run, status, pause(Int), resume, validate

    init(_ args: [String]) throws {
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
