import Testing

@testable import Gooko

/// Every transition of `ChatReader`, and the intent each mode gives an update.
struct ChatReaderTests {
    private func reader(_ mode: ChatReader.Mode) -> ChatReader {
        var reader = ChatReader()
        switch mode {
        case .following: break
        case .reading: reader.scrolled(nearBottom: false)
        case .gliding: reader.glideStarted()
        case .jumping(let id): reader.jump(to: id)
        }
        #expect(reader.mode == mode)
        return reader
    }

    private static let modes: [ChatReader.Mode] = [.following, .reading, .gliding, .jumping("e1")]

    @Test("Opens following the bottom")
    func startsFollowing() {
        let reader = ChatReader()
        #expect(reader.mode == .following)
        #expect(reader.sticksToBottom)
        #expect(!reader.waiting)
    }

    @Test("A finger takes over from any mode: following within 24 pt of the bottom, reading further up")
    func scrolledFromAnyMode() {
        for mode in Self.modes {
            var near = reader(mode)
            near.scrolled(nearBottom: true)
            #expect(near.mode == .following, "\(mode)")
            var far = reader(mode)
            far.scrolled(nearBottom: false)
            #expect(far.mode == .reading, "\(mode)")
        }
    }

    @Test("A fling still coasting from before a search jump leaves the jump pending; a finger cancels it")
    func flingKeepsJump() {
        var r = reader(.jumping("e9"))
        r.scrolled(nearBottom: false, byFinger: false)
        #expect(r.jumpTarget == "e9")
        r.scrolled(nearBottom: false, byFinger: true)
        #expect(r.mode == .reading)
        // Coasting moves following and reading as a finger does.
        var f = reader(.following)
        f.scrolled(nearBottom: false, byFinger: false)
        #expect(f.mode == .reading)
    }

    @Test(
        "The bottom button with Reduce Motion follows from any mode (a pending jump is dropped) and lets a put-off update in"
    )
    func snappedToBottom() {
        for mode in Self.modes {
            var r = reader(mode)
            let flushed = r.snappedToBottom()
            #expect(r.mode == .following, "\(mode)")
            #expect(!flushed)
        }
        var r = reader(.reading)
        _ = r.intent(topOnly: false, fingerDown: false, moving: true)
        let flushed = r.snappedToBottom()
        #expect(flushed)
    }

    @Test("A scroll ending settles following or reading, but leaves a glide or a pending jump alone")
    func scrollEnded() {
        for mode in Self.modes {
            for nearBottom in [true, false] {
                var r = reader(mode)
                _ = r.scrollEnded(nearBottom: nearBottom)
                switch mode {
                case .following, .reading: #expect(r.mode == (nearBottom ? .following : .reading), "\(mode)")
                case .gliding, .jumping: #expect(r.mode == mode, "\(mode)")
                }
            }
        }
    }

    @Test("The bottom button glides from any mode, and landing follows")
    func glide() {
        for mode in Self.modes {
            var r = reader(mode)
            r.glideStarted()
            #expect(r.mode == .gliding)
            #expect(r.sticksToBottom)
            _ = r.glideLanded()
            #expect(r.mode == .following)
        }
        // A finger stopped the glide first: landing late changes nothing.
        var r = reader(.reading)
        _ = r.glideLanded()
        #expect(r.mode == .reading)
    }

    @Test("A jump waits for its row, then reads there")
    func jump() {
        for mode in Self.modes {
            var r = reader(mode)
            r.jump(to: "e9")
            #expect(r.jumpTarget == "e9")
            #expect(!r.sticksToBottom)
            r.jumpLanded()
            #expect(r.mode == .reading)
            #expect(r.jumpTarget == nil)
        }
    }

    @Test("Following gives the bottom, unless a finger is down")
    func followingIntent() {
        var r = reader(.following)
        let got1 = r.intent(topOnly: false, fingerDown: false, moving: false)
        #expect(got1 == .followBottom)
        let got2 = r.intent(topOnly: true, fingerDown: false, moving: false)
        #expect(got2 == .followBottom)
        let got3 = r.intent(topOnly: false, fingerDown: true, moving: true)
        #expect(got3 == .hold(nil))
    }

    @Test("Reading holds the row read; mid-scroll, a change below waits and one above goes in")
    func readingIntent() {
        var r = reader(.reading)
        let got4 = r.intent(topOnly: false, fingerDown: false, moving: false)
        #expect(got4 == .hold(nil))
        let got5 = r.intent(topOnly: true, fingerDown: true, moving: true)
        #expect(got5 == .hold(nil))
        #expect(!r.waiting)
        let got6 = r.intent(topOnly: false, fingerDown: false, moving: true)
        #expect(got6 == .wait)
        #expect(r.waiting)
        let got7 = r.scrollEnded(nearBottom: false)
        #expect(got7, "the scroll ending lets it in")
        #expect(!r.waiting)
        let again = r.scrollEnded(nearBottom: false)
        #expect(!again, "once")
    }

    @Test("Gliding and jumping hold what is on screen (the glide and the jump move it themselves)")
    func glidingAndJumpingIntent() {
        for mode in [ChatReader.Mode.gliding, .jumping("e1")] {
            var r = reader(mode)
            let got8 = r.intent(topOnly: false, fingerDown: false, moving: false)
            #expect(got8 == .hold(nil), "\(mode)")
            let got9 = r.intent(topOnly: false, fingerDown: false, moving: true)
            #expect(got9 == .hold(nil), "\(mode)")
        }
    }

    @Test("A put-off update goes in when the glide lands")
    func waitingFlushedByGlide() {
        var r = reader(.reading)
        let got10 = r.intent(topOnly: false, fingerDown: false, moving: true)
        #expect(got10 == .wait)
        r.glideStarted()
        let got11 = r.glideLanded()
        #expect(got11)
        #expect(!r.waiting)
    }

    @Test("A tapped disclosure holds its row through the next update, in every mode, then the reader's intent is back")
    func toggledRowHeldOnce() {
        for mode in Self.modes {
            var r = reader(mode)
            r.toggled(row: "e4", revealTop: false)
            let got12 = r.intent(topOnly: false, fingerDown: false, moving: true)
            #expect(got12 == .hold("e4"), "\(mode)")
            let got13 = r.intent(topOnly: false, fingerDown: false, moving: false)
            #expect(got13 != .hold("e4"), "\(mode)")
            let got14 = r.committed()
            #expect(got14 == nil)
        }
    }

    @Test("A long message collapsed from its end brings its top back once")
    func revealOnce() {
        var r = reader(.reading)
        r.toggled(row: "u3", revealTop: true)
        _ = r.intent(topOnly: false, fingerDown: false, moving: false)
        let got15 = r.committed()
        #expect(got15 == "u3")
        let got16 = r.committed()
        #expect(got16 == nil)
    }

    @Test("After a held update the reader follows or reads by where it ended up; a glide or a jump is left alone")
    func heldSettles() {
        for mode in Self.modes {
            for nearBottom in [true, false] {
                var r = reader(mode)
                r.held(nearBottom: nearBottom)
                switch mode {
                case .following, .reading: #expect(r.mode == (nearBottom ? .following : .reading), "\(mode)")
                case .gliding, .jumping: #expect(r.mode == mode, "\(mode)")
                }
            }
        }
    }

    @Test("A commit clears a put-off update")
    func commitClearsWaiting() {
        var r = reader(.reading)
        _ = r.intent(topOnly: false, fingerDown: false, moving: true)
        _ = r.committed()
        #expect(!r.waiting)
    }

    @Test("A menu or a selection holds the page at the bottom too; a closed menu follows on, an ended selection stays")
    func holding() {
        var menu = reader(.following)
        menu.holdBegan()
        #expect(!menu.sticksToBottom)
        let held = menu.intent(topOnly: false, fingerDown: false, moving: false)
        #expect(held == .hold(nil))
        // The reply grew past the bottom meanwhile.
        menu.held(nearBottom: false)
        let catchesUp = menu.holdEnded(nearBottom: false, resume: true)
        #expect(catchesUp)
        let after = menu.intent(topOnly: false, fingerDown: false, moving: false)
        #expect(after == .followBottom)

        var selection = reader(.following)
        selection.holdBegan()
        let selectionGoes = selection.holdEnded(nearBottom: false, resume: false)
        #expect(!selectionGoes)
        #expect(selection.mode == .reading)

        var still = reader(.following)
        still.holdBegan()
        let stillGoes = still.holdEnded(nearBottom: true, resume: false)
        #expect(!stillGoes)
        #expect(still.mode == .following)

        // Reading further up: no reason to go anywhere.
        var up = reader(.reading)
        up.holdBegan()
        let upGoes = up.holdEnded(nearBottom: false, resume: true)
        #expect(!upGoes)
        #expect(up.mode == .reading)
        // The bottom button still goes there.
        var gliding = reader(.following)
        gliding.holdBegan()
        gliding.glideStarted()
        #expect(gliding.sticksToBottom)
    }
}
