import Foundation
import UIKit

/// Coordinates automatic pairing retries when iOS interrupts the first network calls with system permission alerts
/// (Wireless Data on Mainland China devices, followed by Local Network on LAN hosts) so Connect only needs one tap.
enum PairingPermissionRetry {
    static func isRetryable(_ error: Error) -> Bool {
        if error is CancellationError { return false }
        if let transport = error as? TransportError {
            switch transport {
            case .fingerprintMismatch, .pairingFailed, .invalidURL, .noAddresses, .revoked, .unauthorized:
                return false
            case .handshakeTimeout, .closedBeforeOpen, .requestTimeout, .requestFailed, .disconnected:
                return true
            }
        }
        return true
    }

    @MainActor
    static func run<T>(
        maxRetries: Int = 2,
        permissionAlertGrace: Duration = .milliseconds(550),
        postResumeSettle: Duration = .milliseconds(350),
        isAppActive: @escaping @MainActor () -> Bool = { UIApplication.shared.applicationState == .active },
        watchResignActive: @escaping @MainActor (@escaping @MainActor () -> Void) -> @MainActor () -> Void = {
            handler in
            let token = NotificationCenter.default.addObserver(
                forName: UIApplication.willResignActiveNotification, object: nil, queue: .main
            ) { _ in
                MainActor.assumeIsolated { handler() }
            }
            return { NotificationCenter.default.removeObserver(token) }
        },
        waitUntilActive: @escaping @MainActor () async -> Void = {
            if UIApplication.shared.applicationState == .active { return }
            for await _ in NotificationCenter.default.notifications(named: UIApplication.didBecomeActiveNotification) {
                if UIApplication.shared.applicationState == .active { break }
            }
        },
        attempt: () async throws -> T
    ) async throws -> T {
        var retriesRemaining = maxRetries
        while true {
            try Task.checkCancellation()
            var resignedDuringAttempt = !isAppActive()
            let stopWatching = watchResignActive { resignedDuringAttempt = true }
            defer { stopWatching() }

            do {
                return try await attempt()
            } catch {
                try Task.checkCancellation()
                guard retriesRemaining > 0, isRetryable(error) else {
                    throw error
                }
                // iOS can fail the socket right before SpringBoard delivers `willResignActive` for the Wireless Data
                // or Local Network alert; give the system prompt a short window to surface.
                if !resignedDuringAttempt && isAppActive() {
                    try await Task.sleep(for: permissionAlertGrace)
                }
                try Task.checkCancellation()
                guard resignedDuringAttempt || !isAppActive() else {
                    throw error
                }
                if !isAppActive() {
                    await waitUntilActive()
                }
                try Task.checkCancellation()
                try await Task.sleep(for: postResumeSettle)
                retriesRemaining -= 1
            }
        }
    }
}
