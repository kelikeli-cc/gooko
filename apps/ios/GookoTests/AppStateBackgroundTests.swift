import Foundation
import Testing
import UIKit
@testable import Gooko

private struct InMemoryPairingStorage: PairingStorage {
    let pairing: StoredPairing?

    func load() throws -> StoredPairing? { pairing }
    func save(_ pairing: StoredPairing) throws {}
    func delete() throws {}
}

@MainActor
private final class MockBackgroundTaskController: BackgroundTaskController {
    private var nextRawValue = 100
    private(set) var beganNames: [String] = []
    private(set) var beganIds: [UIBackgroundTaskIdentifier] = []
    private(set) var endedIds: [UIBackgroundTaskIdentifier] = []
    private(set) var expirationHandlers: [UIBackgroundTaskIdentifier: @MainActor @Sendable () -> Void] = [:]
    private var endWaiters: [CheckedContinuation<UIBackgroundTaskIdentifier, Never>] = []

    func beginTask(
        name: String,
        expirationHandler: @escaping @MainActor @Sendable () -> Void
    ) -> UIBackgroundTaskIdentifier {
        let id = UIBackgroundTaskIdentifier(rawValue: nextRawValue)
        nextRawValue += 1
        beganNames.append(name)
        beganIds.append(id)
        expirationHandlers[id] = expirationHandler
        return id
    }

    func endTask(_ identifier: UIBackgroundTaskIdentifier) {
        endedIds.append(identifier)
        let waiters = endWaiters
        endWaiters.removeAll()
        for waiter in waiters {
            waiter.resume(returning: identifier)
        }
    }

    func expire(_ identifier: UIBackgroundTaskIdentifier) {
        expirationHandlers[identifier]?()
    }

    func waitForEnd() async -> UIBackgroundTaskIdentifier {
        if let last = endedIds.last {
            return last
        }
        return await withCheckedContinuation { continuation in
            endWaiters.append(continuation)
        }
    }
}

@MainActor
@Suite("AppState background sync")
struct AppStateBackgroundTests {
    private func makeFixture() throws -> (
        appState: AppState,
        connection: GookoConnection,
        draftStore: ComposerDraftStore,
        backgroundTasks: MockBackgroundTaskController,
        defaults: UserDefaults,
        suite: String,
        cacheURL: URL
    ) {
        let suite = "gooko.tests.background.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        let deviceId = "test-bg-\(UUID().uuidString)"
        let pairing = StoredPairing(
            urls: [],
            fp: "sha256:0000000000000000000000000000000000000000000000000000000000000000",
            token: "test-token",
            deviceId: deviceId
        )
        let connection = GookoConnection()
        let draftStore = ComposerDraftStore(defaults: defaults, cloudDebounceMs: 60_000)
        let backgroundTasks = MockBackgroundTaskController()
        let appState = AppState(
            storage: InMemoryPairingStorage(pairing: pairing),
            connection: connection,
            draftStore: draftStore,
            backgroundTasks: backgroundTasks
        )
        appState.bootstrap()
        let cacheURL = try #require(appState.homeCacheURL(for: pairing))
        try? FileManager.default.removeItem(at: cacheURL)
        return (appState, connection, draftStore, backgroundTasks, defaults, suite, cacheURL)
    }

    @Test("Holds a background task until home cache, cloud draft flush, and backgrounded flag finish")
    func holdsBackgroundTaskUntilWorkCompletes() async throws {
        let fixture = try makeFixture()
        defer {
            fixture.defaults.removePersistentDomain(forName: fixture.suite)
            try? FileManager.default.removeItem(at: fixture.cacheURL)
        }

        var pushed: [(String, String)] = []
        var pushStarted: CheckedContinuation<Void, Never>?
        var releasePush: CheckedContinuation<Bool, Never>?
        fixture.draftStore.cloudPusher = { conversation, text, _, _ in
            pushed.append((conversation, text))
            pushStarted?.resume()
            pushStarted = nil
            return await withCheckedContinuation { continuation in
                releasePush = continuation
            }
        }
        fixture.draftStore.setText("草稿同步测试", for: "main")

        let startedTask = Task { @MainActor in
            await withCheckedContinuation { continuation in
                pushStarted = continuation
            }
        }
        fixture.appState.handleSceneBackground()
        await startedTask.value

        #expect(fixture.backgroundTasks.beganIds.count == 1)
        #expect(fixture.backgroundTasks.endedIds.isEmpty)
        #expect(pushed.count == 1)
        #expect(pushed.first?.0 == "main")
        #expect(pushed.first?.1 == "草稿同步测试")

        releasePush?.resume(returning: true)
        releasePush = nil

        let endedId = await fixture.backgroundTasks.waitForEnd()
        #expect(endedId == fixture.backgroundTasks.beganIds.first)
        #expect(fixture.backgroundTasks.endedIds.count == 1)
        #expect(FileManager.default.fileExists(atPath: fixture.cacheURL.path))
        #expect(await fixture.connection.isBackgrounded)

        // Reloading from UserDefaults should see the synced draft without dirtyCloud still set.
        let reloaded = ComposerDraftStore(defaults: fixture.defaults, cloudDebounceMs: 0)
        var repushed = 0
        reloaded.cloudPusher = { _, _, _, _ in
            repushed += 1
            return true
        }
        await reloaded.flushCloud()
        #expect(reloaded.text(for: "main") == "草稿同步测试")
        #expect(repushed == 0)

        await fixture.connection.stop()
    }

    @Test("Expiration handler cancels in-flight cloud sync and ends the background task synchronously")
    func expirationCancelsWorkAndEndsTaskOnce() async throws {
        let fixture = try makeFixture()
        defer {
            fixture.defaults.removePersistentDomain(forName: fixture.suite)
            try? FileManager.default.removeItem(at: fixture.cacheURL)
        }

        var pushCancelled = false
        var pushStarted: CheckedContinuation<Void, Never>?
        fixture.draftStore.cloudPusher = { _, _, _, _ in
            pushStarted?.resume()
            pushStarted = nil
            do {
                try await Task.sleep(for: .seconds(30))
                return true
            } catch {
                pushCancelled = true
                return false
            }
        }
        fixture.draftStore.setText("待重试草稿", for: "main")

        let startedTask = Task { @MainActor in
            await withCheckedContinuation { continuation in
                pushStarted = continuation
            }
        }
        fixture.appState.handleSceneBackground()
        await startedTask.value

        let taskId = try #require(fixture.backgroundTasks.beganIds.first)
        #expect(fixture.backgroundTasks.endedIds.isEmpty)

        // Expiration must call endTask synchronously before returning.
        fixture.backgroundTasks.expire(taskId)
        #expect(fixture.backgroundTasks.endedIds == [taskId])

        try? await Task.sleep(for: .milliseconds(50))
        #expect(pushCancelled)
        #expect(fixture.backgroundTasks.endedIds == [taskId])

        // Local draft was persisted before cloud sync and remains dirty so it retries later.
        let reloaded = ComposerDraftStore(defaults: fixture.defaults, cloudDebounceMs: 0)
        var retriedText: String?
        reloaded.cloudPusher = { _, text, _, _ in
            retriedText = text
            return true
        }
        await reloaded.flushCloud()
        #expect(retriedText == "待重试草稿")

        await fixture.connection.stop()
    }

    @Test("Returning to foreground clears the backgrounded state at once, though going away's cache writes still wait")
    func foregroundDoesNotWaitForCacheWrites() async throws {
        let fixture = try makeFixture()
        defer {
            fixture.defaults.removePersistentDomain(forName: fixture.suite)
            try? FileManager.default.removeItem(at: fixture.cacheURL)
        }
        // The cache writes wait behind this one (on a busy machine, utility work can wait seconds for a thread).
        var release: CheckedContinuation<Void, Never>?
        let gate = Task { @MainActor in
            await withCheckedContinuation { release = $0 }
        }
        fixture.appState.homeCacheIO = Task { await gate.value }

        fixture.appState.handleSceneBackground()
        let deadline = ContinuousClock.now + .seconds(5)
        while ContinuousClock.now < deadline, await fixture.connection.isBackgrounded == false {
            try? await Task.sleep(for: .milliseconds(20))
        }
        #expect(await fixture.connection.isBackgrounded)

        fixture.appState.handleSceneActive()
        let back = ContinuousClock.now + .seconds(5)
        while ContinuousClock.now < back, await fixture.connection.isBackgrounded {
            try? await Task.sleep(for: .milliseconds(20))
        }
        #expect(await fixture.connection.isBackgrounded == false, "the connection waited for the cache writes")

        release?.resume()
        await gate.value
        // Not waited for: past the connection it asks for the notification settings, which a simulator just booted
        // answers after minutes.
        fixture.appState.sceneActiveTask?.cancel()
        await fixture.connection.stop()
    }

    @Test("Away and back twice while the first going away is stalled: the connection ends up foregrounded")
    func lateAwayDoesNotBackgroundAfterReturn() async throws {
        let fixture = try makeFixture()
        defer {
            fixture.defaults.removePersistentDomain(forName: fixture.suite)
            try? FileManager.default.removeItem(at: fixture.cacheURL)
        }
        // The first going away waits for a client-state sync still under way.
        var release: CheckedContinuation<Void, Never>?
        let gate = Task { @MainActor in
            await withCheckedContinuation { release = $0 }
        }
        while release == nil { await Task.yield() }
        fixture.appState.clientStateTask = Task { await gate.value }

        fixture.appState.handleSceneBackground()
        fixture.appState.handleSceneActive()
        fixture.appState.handleSceneBackground()
        fixture.appState.handleSceneActive()
        // Let the second return take effect, if it does before the first going away is done (it must not).
        // (Backgrounded by the second going away, then cleared by the second return.)
        let settle = ContinuousClock.now + .seconds(1)
        var seenAway = false
        while ContinuousClock.now < settle {
            let backgrounded = await fixture.connection.isBackgrounded
            if backgrounded { seenAway = true } else if seenAway { break }
            try? await Task.sleep(for: .milliseconds(10))
        }
        // The first one's `setBackgrounded(true)` now comes.
        release?.resume()
        await gate.value
        // Both goings away are done, then the return that waited for them (its connection part: see above).
        await fixture.appState.backgroundAwayTask?.value
        let back = ContinuousClock.now + .seconds(5)
        while ContinuousClock.now < back, await fixture.connection.isBackgrounded {
            try? await Task.sleep(for: .milliseconds(20))
        }
        try? await Task.sleep(for: .milliseconds(200))
        #expect(await fixture.connection.isBackgrounded == false, "a late going away backgrounded the connection again")

        fixture.appState.sceneActiveTask?.cancel()
        await fixture.connection.stop()
    }

    @Test("Returning to foreground cancels pending background work and clears backgrounded state")
    func foregroundCancelsBackgroundWork() async throws {
        let fixture = try makeFixture()
        defer {
            fixture.defaults.removePersistentDomain(forName: fixture.suite)
            try? FileManager.default.removeItem(at: fixture.cacheURL)
        }

        var pushCancelled = false
        var pushStarted: CheckedContinuation<Void, Never>?
        fixture.draftStore.cloudPusher = { _, _, _, _ in
            pushStarted?.resume()
            pushStarted = nil
            do {
                try await Task.sleep(for: .seconds(30))
                return true
            } catch {
                pushCancelled = true
                return false
            }
        }
        fixture.draftStore.setText("切回前台", for: "main")

        let startedTask = Task { @MainActor in
            await withCheckedContinuation { continuation in
                pushStarted = continuation
            }
        }
        fixture.appState.handleSceneBackground()
        await startedTask.value

        let taskId = try #require(fixture.backgroundTasks.beganIds.first)
        fixture.appState.handleSceneActive()
        #expect(fixture.backgroundTasks.endedIds == [taskId])

        // Both happen on a task of their own: give a slow machine time, but not forever.
        let deadline = ContinuousClock.now + .seconds(5)
        while ContinuousClock.now < deadline {
            if pushCancelled, await fixture.connection.isBackgrounded == false { break }
            try? await Task.sleep(for: .milliseconds(20))
        }
        #expect(pushCancelled)
        // What the app saw, for a failure that only a CI simulator has shown so far.
        let state = fixture.appState
        var sceneActiveDone = false
        if let sceneActive = state.sceneActiveTask {
            Task { @MainActor in
                await sceneActive.value
                sceneActiveDone = true
            }
            try? await Task.sleep(for: .milliseconds(200))
        }
        let seen: Comment = """
            backgroundedAt=\(String(describing: state.backgroundedAt)) \
            sceneActiveTask=\(state.sceneActiveTask == nil ? "nil" : sceneActiveDone ? "done" : "running") \
            status=\(state.connectionStatus) paired=\(state.pairing != nil) \
            applicationState=\(UIApplication.shared.applicationState.rawValue)
            """
        #expect(await fixture.connection.isBackgrounded == false, seen)

        await fixture.connection.stop()
    }
}
