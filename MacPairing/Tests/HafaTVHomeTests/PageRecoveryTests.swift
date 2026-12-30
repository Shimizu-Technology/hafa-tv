import Foundation
import Testing
@testable import HafaTVHome

private func look(_ screen: Screen = .launcher, ours: Bool = true, active: Bool = false, busy: Bool = false,
                  turn: Bool = false, deciding: Bool = false, paused: Bool = false,
                  woken: Bool = false) -> PageRecovery.Look {
    .init(screen: screen, ours: ours, pageActive: active, childBusy: busy, turnOpen: turn, deciding: deciding, paused: paused,
          justWoken: woken)
}

/// `#expect` can't call a mutating method, so the tests hold it by reference.
private final class Subject {
    var value = PageRecovery()
    func isDue(_ look: PageRecovery.Look, at now: TimeInterval) -> Bool { value.isDue(look, at: now) }
    func recordSent(at now: TimeInterval) { value.recordSent(at: now) }
    func recordRefused(at now: TimeInterval) { value.recordRefused(at: now) }
}

@Suite(.timeLimit(.minutes(2))) struct PageRecoveryTests {
    @Test func dueOnlyAfterTheQuietTimeOnOurOwnPage() {
        let recovery = Subject()
        #expect(!recovery.isDue(look(), at: 100))
        #expect(!recovery.isDue(look(), at: 114.9))
        #expect(recovery.isDue(look(), at: 115))
        #expect(!recovery.isDue(look(deciding: true), at: 116))
        #expect(recovery.isDue(look(), at: 117), "a question on a phone only holds it")
    }

    @Test func aTVThatWasJustTurnedOnWaitsForNothingButTakesNothingAway() {
        #expect(Subject().isDue(look(woken: true), at: 100))
        for other in [look(ours: false, woken: true), look(active: true, woken: true), look(busy: true, woken: true),
                      look(turn: true, woken: true), look(deciding: true, woken: true), look(paused: true, woken: true),
                      look(.otherInput, woken: true), look(.native, woken: true), look(.jellyfin, woken: true),
                      look(.web, woken: true), look(.home, woken: true), look(.unknown, woken: true)] {
            #expect(!Subject().isDue(other, at: 100), "\(other)")
        }
    }

    @Test func aGamePageWithoutItsGameIsOursWhateverElseIsKnown() {
        let recovery = Subject()
        #expect(!recovery.isDue(look(.game, ours: false), at: 100))
        #expect(!recovery.isDue(look(.game, ours: false), at: 114.9))
        #expect(recovery.isDue(look(.game, ours: false), at: 115))
        #expect(Subject().isDue(look(.game, ours: false, woken: true), at: 100))
        for other in [look(.game, active: true, woken: true), look(.game, busy: true, woken: true),
                      look(.game, turn: true, woken: true), look(.game, deciding: true, woken: true),
                      look(.game, paused: true, woken: true)] {
            #expect(!Subject().isDue(other, at: 100), "\(other)")
        }
    }

    @Test func theHomeAfterAGameIsOursButNoFault() {
        let recovery = Subject()
        for at in stride(from: 0.0, to: 500, by: 100) {
            _ = recovery.isDue(look(active: true), at: at)
            #expect(!recovery.value.leftOnHome)
            recovery.value.recordGameEnded(at: at + 50)
            #expect(recovery.value.leftOnHome)
        }
        // Five games later the next lost page still gets the first wait.
        #expect(!recovery.isDue(look(), at: 451))
        #expect(recovery.isDue(look(), at: 480))
        // And if Hafa TV doesn't open from there, it gets new tries.
        let early = recovery.value.shouldRetryFromHome(look(.home), triesSpent: true, at: 479)
        let later = recovery.value.shouldRetryFromHome(look(.home), triesSpent: true, at: 480)
        #expect(!early && later)
    }

    @Test func everyOtherSituationStartsTheQuietTimeAgain() {
        let others = [look(ours: false), look(active: true), look(busy: true), look(turn: true), look(paused: true),
                      look(.off), look(.otherInput), look(.home), look(.bootHome), look(.native), look(.jellyfin), look(.web)]
        for other in others {
            let recovery = Subject()
            _ = recovery.isDue(look(), at: 0)
            #expect(!recovery.isDue(other, at: 20), "\(other)")
            #expect(!recovery.isDue(look(), at: 21), "\(other)")
            #expect(!recovery.isDue(look(), at: 35), "\(other)")
            #expect(recovery.isDue(look(), at: 36), "\(other)")
        }
        // A read that fails sends nothing, but the page doesn't get younger by it.
        for unread in [look(.unknown), look(.unreachable)] {
            let recovery = Subject()
            _ = recovery.isDue(look(), at: 0)
            #expect(!recovery.isDue(unread, at: 20))
            #expect(recovery.isDue(look(), at: 21))
        }
    }

    @Test func waitsStartOverOnlyAfterASteadyPageOrTheTVWasOff() {
        func next(after steps: (Subject) -> Void) -> TimeInterval {
            let recovery = Subject()
            for at in [0.0, 1, 2, 3] { recovery.recordSent(at: at) } // now waiting 300 s
            steps(recovery)
            recovery.recordSent(at: 1000)
            _ = recovery.isDue(look(), at: 1000)
            return (1001...2000).map(TimeInterval.init).first { recovery.isDue(look(), at: $0) } ?? .infinity
        }
        #expect(next { _ in } == 1300)
        // A page that comes and goes every minute never gets the first wait back.
        #expect(next { r in
            for start in stride(from: 100.0, to: 900, by: 100) {
                _ = r.isDue(look(active: true), at: start)
                _ = r.isDue(look(active: true), at: start + 60)
                _ = r.isDue(look(), at: start + 61)
            }
        } == 1300)
        #expect(next { r in
            _ = r.isDue(look(active: true), at: 100)
            _ = r.isDue(look(active: true), at: 400)
        } == 1030)
        #expect(next { r in _ = r.isDue(look(.off), at: 100) } == 1030)
    }

    @Test func aRefusedCheckWaitsShortlyAndIsNotCounted() {
        let recovery = Subject()
        _ = recovery.isDue(look(), at: 0)
        recovery.recordRefused(at: 15)
        #expect(!recovery.isDue(look(), at: 19))
        #expect(recovery.isDue(look(), at: 20))
        recovery.recordSent(at: 20)
        _ = recovery.isDue(look(), at: 20)
        #expect(!recovery.isDue(look(), at: 49))
        #expect(recovery.isDue(look(), at: 50))
    }

    @Test func newTriesFromVizioHomeOnlyWhenWeOpenedIt() {
        func retry(_ recovery: Subject, _ screen: Screen = .home, spent: Bool = true, turn: Bool = false,
                   busy: Bool = false, deciding: Bool = false, paused: Bool = false, at now: TimeInterval) -> Bool {
            let look = look(screen, busy: busy, turn: turn, deciding: deciding, paused: paused)
            return recovery.value.shouldRetryFromHome(look, triesSpent: spent, at: now)
        }
        let person = Subject()
        #expect(!retry(person, at: 1000))
        #expect(!person.value.holdsLaunch(deciding: true))

        let ours = Subject()
        ours.recordSent(at: 0)
        #expect(ours.value.holdsLaunch(deciding: true) && !ours.value.holdsLaunch(deciding: false))
        #expect(!retry(ours, at: 29))
        #expect(!retry(ours, spent: false, at: 40))
        #expect(!retry(ours, turn: true, at: 40))
        #expect(!retry(ours, paused: true, at: 40))
        #expect(!retry(ours, busy: true, at: 40))
        #expect(!retry(ours, deciding: true, at: 40))
        #expect(!retry(ours, .launcher, at: 40))
        #expect(retry(ours, at: 40))
        #expect(!retry(ours, at: 99))
        #expect(retry(ours, at: 100))
        // Someone used the TV since, so Vizio Home is theirs again.
        for used in [look(.native), look(.off), look(.otherInput), look(.jellyfin), look(active: true)] {
            let recovery = Subject()
            recovery.recordSent(at: 0)
            _ = recovery.isDue(used, at: 10)
            #expect(!retry(recovery, at: 1000), "\(used)")
        }
    }
}
