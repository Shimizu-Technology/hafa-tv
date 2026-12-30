import Foundation
import Testing
@testable import HafaTVOperator

private func event(_ text: String) throws -> HostEvent { try HostEvent(line: Data(text.utf8)) }

@Test(.timeLimit(.minutes(2))) func acceptsEveryContractState() throws {
    for state in HostState.allCases where state != .comparing && state != .selected && !state.isNative {
        let parsed = try event(#"{"revision":4,"state":"\#(state.rawValue)"}"#)
        #expect(parsed.state == state && parsed.revision == 4 && parsed.comparison == nil && parsed.tile == nil)
    }
    let comparing = try event(#"{"revision":1,"state":"comparing","comparison":"0123456789ab"}"#)
    #expect(comparing.comparison?.groups == ["0123", "4567", "89ab"])
    for tile in Tile.allCases {
        let selected = try event(#"{"tile":"\#(tile.rawValue)","state":"selected","revision":2}"#)
        #expect(selected.tile == tile)
    }
    let nativeStates: [HostState] = [.nativePending, .nativeVerified, .nativeAlreadyOpen, .nativeNotSent]
    #expect(HostState.allCases.filter(\.isNative) == nativeStates)
    for state in nativeStates {
        for tile in Tile.allCases where tile != .jellyfin {
            let parsed = try event(#"{"revision":3,"state":"\#(state.rawValue)","tile":"\#(tile.rawValue)"}"#)
            #expect(parsed.state == state && parsed.revision == 3 && parsed.tile == tile
                    && parsed.comparison == nil && parsed.set == nil)
        }
    }
}

@Test(.timeLimit(.minutes(2))) func rejectsAnythingOutsideTheContract() {
    let malformed = [
        "", "[]", "null", "1", #"{"revision":1}"#, #"{"state":"idle"}"#,
        #"{"revision":true,"state":"idle"}"#, #"{"revision":1.0,"state":"idle"}"#,
        #"{"revision":1e2,"state":"idle"}"#, #"{"revision":-1,"state":"idle"}"#,
        #"{"revision":"1","state":"idle"}"#, #"{"revision":9007199254740993,"state":"idle"}"#,
        #"{"revision":1,"state":"Idle"}"#, #"{"revision":1,"state":"launching"}"#,
        #"{"revision":1,"state":"ConfirmingJellyfin"}"#, #"{"revision":1,"state":"ConfirmedJellyfin"}"#,
        #"{"revision":1,"state":"NativePending","tile":"YouTube"}"#,
        #"{"revision":1,"state":"nativeVerified"}"#,
        #"{"revision":1,"state":"nativePending"}"#,
        #"{"revision":1,"state":"nativeAlreadyOpen"}"#,
        #"{"revision":1,"state":"nativeNotSent"}"#,
        #"{"revision":1,"state":"comparing"}"#, #"{"revision":1,"state":"selected"}"#,
        #"{"revision":1,"state":"comparing","comparison":"0123456789AB"}"#,
        #"{"revision":1,"state":"comparing","comparison":"0123456789a"}"#,
        #"{"revision":1,"state":"comparing","comparison":"0123456789abc"}"#,
        #"{"revision":1,"state":"comparing","comparison":"0123 4567 89"}"#,
        "{\"revision\":1,\"state\":\"idle\"}\r", "{\"revision\":1,\"state\":\"idlé\"}",
        #"{"revision":1,"state":"idle","pad":""# + String(repeating: "x", count: 200) + #""}"#
    ]
    for line in malformed {
        #expect(throws: ProtocolViolation.self, "\(line)") { try event(line) }
    }
    let unexpected = [
        #"{"revision":1,"state":"idle","message":"hello"}"#,
        #"{"revision":1,"state":"active","comparison":"0123456789ab"}"#,
        #"{"revision":1,"state":"active","tile":"Jellyfin"}"#,
        #"{"revision":1,"state":"confirmingJellyfin","tile":"Jellyfin"}"#,
        #"{"revision":1,"state":"confirmingJellyfin","comparison":"0123456789ab"}"#,
        #"{"revision":1,"state":"confirmingJellyfin","attempt":"a-1"}"#,
        #"{"revision":1,"state":"confirmingJellyfin","deadline":10000}"#,
        #"{"revision":1,"state":"confirmedJellyfin","tile":"Jellyfin"}"#,
        #"{"revision":1,"state":"confirmedJellyfin","comparison":"0123456789ab"}"#,
        #"{"revision":1,"state":"confirmedJellyfin","id":"j-1"}"#,
        #"{"revision":1,"state":"nativePending","tile":"Jellyfin"}"#,
        #"{"revision":1,"state":"nativeVerified","tile":"Jellyfin"}"#,
        #"{"revision":1,"state":"nativeAlreadyOpen","tile":"Jellyfin"}"#,
        #"{"revision":1,"state":"nativeNotSent","tile":"Jellyfin"}"#,
        #"{"revision":1,"state":"nativePending","tile":"youtube"}"#,
        #"{"revision":1,"state":"nativeVerified","tile":"Disney"}"#,
        #"{"revision":1,"state":"nativeAlreadyOpen","tile":"Example"}"#,
        #"{"revision":1,"state":"nativeNotSent","tile":7}"#,
        #"{"revision":1,"state":"nativeNotSent","tile":null}"#,
        #"{"revision":1,"state":"nativePending","tile":"YouTube","comparison":"0123456789ab"}"#,
        #"{"revision":1,"state":"nativeVerified","tile":"YouTube","set":"this"}"#,
        #"{"revision":1,"state":"nativeAlreadyOpen","tile":"Netflix","appId":"1"}"#,
        #"{"revision":1,"state":"nativeNotSent","tile":"Hulu","reason":"offline"}"#,
        #"{"revision":1,"state":"selected","tile":"jellyfin"}"#,
        #"{"revision":1,"state":"selected","tile":"Example"}"#,
        #"{"revision":1,"state":"selected","tile":7}"#,
        #"{"revision":1,"state":"comparing","comparison":12}"#
    ]
    for line in unexpected {
        #expect(throws: ProtocolViolation.unexpectedField, "\(line)") { try event(line) }
    }
}

@Test(.timeLimit(.minutes(2))) func actionLinesCarryOnlyActionAndRevision() throws {
    for action in OperatorAction.allCases {
        let line = action.line(revision: 12)
        #expect(String(decoding: line, as: UTF8.self) == "{\"action\":\"\(action.rawValue)\",\"revision\":12}\n")
        let object = try #require(try JSONSerialization.jsonObject(with: line) as? [String: Any])
        #expect(Set(object.keys) == ["action", "revision"])
    }
    #expect(String(decoding: OperatorAction.confirmJellyfin.line(revision: 4), as: UTF8.self)
            == "{\"action\":\"confirmJellyfin\",\"revision\":4}\n")
}

@Test(.timeLimit(.minutes(2))) func supervisedWarningsNameOnlyWhoseTVTheyBelongTo() throws {
    #expect(try event(#"{"revision":1,"state":"warning"}"#).set == nil)
    for set in WarningSet.allCases {
        let parsed = try event(#"{"revision":1,"state":"warning","set":"\#(set.rawValue)"}"#)
        #expect(parsed.state == .warning && parsed.set == set)
    }
    #expect(WarningSet.selected.rawValue == "this")
    let digest = String(repeating: "a", count: 64)
    for line in [#"{"revision":1,"state":"acknowledged","set":"this"}"#, #"{"revision":1,"state":"idle","set":"other"}"#,
                 #"{"revision":1,"state":"warning","set":"mine"}"#, #"{"revision":1,"state":"warning","set":"This"}"#,
                 #"{"revision":1,"state":"warning","set":1}"#, #"{"revision":1,"state":"warning","set":null}"#,
                 #"{"revision":1,"state":"warning","set":"\#(digest)"}"#] {
        #expect(throws: ProtocolViolation.unexpectedField, "\(line)") { try event(line) }
    }
}
