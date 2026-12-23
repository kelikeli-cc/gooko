import SwiftUI

private enum TestPushState: Equatable {
    case idle
    case sending
    case sent
}

/// Settings → Notifications: push to this phone, the person's quiet hours, and time-sensitive notifications from assistants.
struct NotificationSettingsView: View {
    @Bindable var appState: AppState
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var loaded = false
    @State private var quietEnabled = false
    @State private var quietStart = "22:00"
    @State private var quietEnd = "09:00"
    @State private var aiTimeSensitive = true
    /// An older server has no such setting: the section is left out.
    @State private var aiTimeSensitiveSupported = false
    @State private var timeSensitiveSaveGeneration = 0
    @State private var pushSettingsLoaded = false
    @State private var pushEnabled = true
    @State private var pushAlwaysToPhone = false
    @State private var pushSessionAskUser = true
    @State private var loading = true
    @State private var requestingPermission = false
    @State private var pushSaveGeneration = 0
    @State private var quietSaveGeneration = 0
    @State private var testPushState: TestPushState = .idle
    @State private var testPushResetTask: Task<Void, Never>?
    @State private var testPushSuccessTick = 0
    @State private var errorText: String?

    private static let clockSlots: [String] = (0..<48).map { String(format: "%02d:%02d", $0 / 2, ($0 % 2) * 30) }
    private var isConnected: Bool { appState.connectionStatus == .connected }
    private var canInteract: Bool { loaded && isConnected }
    private var canSendTestPush: Bool {
        let pm = appState.pushManager
        return canInteract && pushSettingsLoaded && pushEnabled
            && pm.isEntitled && pm.hostSupportsDirectForThisApp && pm.isAuthorized && pm.isActiveOnHost
    }

    private func clockOptions(including value: String) -> [String] {
        Self.clockSlots.contains(value) ? Self.clockSlots : (Self.clockSlots + [value]).sorted()
    }

    private func animateTransition(_ updates: () -> Void) {
        if reduceMotion {
            updates()
        } else {
            withAnimation(.snappy(duration: 0.22), updates)
        }
    }

    var body: some View {
        List {
            if let errorText {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(errorText)
                            .font(GookoFont.meta)
                            .foregroundStyle(.red)
                        Button(L10n.t("common.retry")) { Task { await reload() } }
                            .font(GookoFont.metaMedium)
                    }
                }
            }

            if !loaded && loading && errorText == nil {
                Section {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text(L10n.t("common.loading"))
                            .font(GookoFont.secondary)
                            .foregroundStyle(.secondary)
                    }
                    .frame(minHeight: 24)
                }
            } else {
                pushSection
                quietHoursSection
                if aiTimeSensitiveSupported {
                    timeSensitiveSection
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle(L10n.t("notify.title"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if canSendTestPush {
                ToolbarItem(placement: .topBarTrailing) {
                    testPushToolbarButton
                }
            }
        }
        .sensoryFeedback(.success, trigger: testPushSuccessTick)
        .refreshable { await reload() }
        .task { await reload() }
        .onDisappear { testPushResetTask?.cancel() }
    }

    // MARK: - Sections

    private var testPushToolbarButton: some View {
        Button {
            Task { await sendTestPush() }
        } label: {
            switch testPushState {
            case .idle:
                Text(L10n.t("push.testAction"))
                    .font(GookoFont.body)
            case .sending:
                ProgressView()
                    .controlSize(.small)
            case .sent:
                Image(systemName: "checkmark")
                    .font(GookoFont.metaSemibold)
                    .foregroundStyle(.green)
            }
        }
        .disabled(testPushState == .sending || !canSendTestPush)
        .accessibilityLabel(L10n.t("push.sendTest"))
    }

    private var pushSection: some View {
        let pm = appState.pushManager
        return Section {
            if !pm.isEntitled {
                pushStatusRow(L10n.t("push.statusNotEntitled"), systemImage: "bell.slash")
            } else if !pm.hostSupportsDirectForThisApp {
                pushStatusRow(L10n.t("push.statusHostNotReady"), systemImage: "bell.slash")
            } else if pm.authorizationStatus == .notDetermined {
                Button {
                    Task { await requestPushPermission() }
                } label: {
                    HStack {
                        SettingsRowLabel(
                            title: L10n.t("push.allowButton"),
                            systemImage: "bell.badge",
                            iconTint: .accentColor,
                            textTint: .accentColor
                        )
                        Spacer(minLength: 8)
                        if requestingPermission {
                            ProgressView().controlSize(.small)
                        }
                    }
                }
                .disabled(requestingPermission || !isConnected)
            } else if pm.authorizationStatus == .denied {
                pushStatusRow(L10n.t("push.statusDenied"), systemImage: "bell.slash")
                Button {
                    if let url = URL(string: UIApplication.openSettingsURLString) {
                        UIApplication.shared.open(url)
                    }
                } label: {
                    HStack {
                        SettingsRowLabel(
                            title: L10n.t("push.openSystemSettings"),
                            systemImage: "gear",
                            iconTint: .accentColor,
                            textTint: .accentColor
                        )
                        Spacer(minLength: 8)
                        Image(systemName: "arrow.up.forward")
                            .font(GookoFont.badgeSemibold)
                            .foregroundStyle(.tertiary)
                            .accessibilityHidden(true)
                    }
                }
            } else if pushSettingsLoaded {
                Toggle(
                    isOn: Binding(
                        get: { pushEnabled },
                        set: { next in
                            let prev = pushEnabled
                            animateTransition { pushEnabled = next }
                            Task {
                                await savePushSettings(
                                    enabled: next, alwaysPushToPhone: pushAlwaysToPhone,
                                    sessionAskUser: pushSessionAskUser,
                                    rollback: (prev, pushAlwaysToPhone, pushSessionAskUser))
                            }
                        }
                    )
                ) {
                    SettingsRowLabel(title: L10n.t("push.enable"), systemImage: "bell")
                }
                .disabled(!canInteract)

                if pushEnabled {
                    Toggle(
                        isOn: Binding(
                            get: { pushAlwaysToPhone },
                            set: { next in
                                let prev = pushAlwaysToPhone
                                animateTransition { pushAlwaysToPhone = next }
                                Task {
                                    await savePushSettings(
                                        enabled: pushEnabled, alwaysPushToPhone: next,
                                        sessionAskUser: pushSessionAskUser,
                                        rollback: (pushEnabled, prev, pushSessionAskUser))
                                }
                            }
                        )
                    ) {
                        SettingsRowLabel(title: L10n.t("push.alwaysPushToPhone"), systemImage: "macbook.and.iphone")
                    }
                    .disabled(!canInteract)

                    Toggle(
                        isOn: Binding(
                            get: { pushSessionAskUser },
                            set: { next in
                                let prev = pushSessionAskUser
                                pushSessionAskUser = next
                                Task {
                                    await savePushSettings(
                                        enabled: pushEnabled, alwaysPushToPhone: pushAlwaysToPhone,
                                        sessionAskUser: next, rollback: (pushEnabled, pushAlwaysToPhone, prev))
                                }
                            }
                        )
                    ) {
                        SettingsRowLabel(title: L10n.t("push.sessionAskUser"), systemImage: "questionmark.bubble")
                    }
                    .disabled(!canInteract)
                }
            }
        } footer: {
            if let pushError = pm.lastError {
                Text(pushError)
                    .font(GookoFont.meta)
                    .foregroundStyle(.red)
            } else if pm.isEntitled && pm.hostSupportsDirectForThisApp && pm.isAuthorized && pushSettingsLoaded
                && pushEnabled
            {
                if pm.isActiveOnHost {
                    Text(
                        "\(Image(systemName: "lock.fill")) \(L10n.t(pushAlwaysToPhone ? "push.footerAlways" : "push.footerSmart"))"
                    )
                    .font(GookoFont.meta)
                } else {
                    Text(L10n.t("push.statusSyncing"))
                        .font(GookoFont.meta)
                }
            }
        }
    }

    private func pushStatusRow(_ text: String, systemImage: String) -> some View {
        HStack(spacing: 12) {
            Image(systemName: systemImage)
                .font(GookoFont.body)
                .foregroundStyle(.secondary)
                .symbolVariant(.none)
                .frame(width: 22, alignment: .center)
                .accessibilityHidden(true)
            Text(text)
                .font(GookoFont.secondary)
                .foregroundStyle(.secondary)
        }
        .frame(minHeight: 24)
    }

    private var quietHoursSection: some View {
        Section {
            Toggle(
                isOn: Binding(
                    get: { quietEnabled },
                    set: { next in
                        let prev = quietEnabled
                        animateTransition { quietEnabled = next }
                        Task {
                            await saveQuietHours(
                                enabled: next, start: quietStart, end: quietEnd, rollback: (prev, quietStart, quietEnd))
                        }
                    }
                )
            ) {
                SettingsRowLabel(title: L10n.t("notify.quietHours"), systemImage: "moon")
            }
            .disabled(!canInteract)

            if quietEnabled {
                Picker(
                    selection: Binding(
                        get: { quietStart },
                        set: { next in
                            let prev = quietStart
                            quietStart = next
                            Task {
                                await saveQuietHours(
                                    enabled: quietEnabled, start: next, end: quietEnd,
                                    rollback: (quietEnabled, prev, quietEnd))
                            }
                        }
                    )
                ) {
                    ForEach(clockOptions(including: quietStart), id: \.self) {
                        Text($0).font(GookoFont.bodyDigits).tag($0)
                    }
                } label: {
                    Text(L10n.t("notify.quietStart"))
                        .font(GookoFont.body)
                        .frame(minHeight: 24)
                }
                .disabled(!canInteract)

                Picker(
                    selection: Binding(
                        get: { quietEnd },
                        set: { next in
                            let prev = quietEnd
                            quietEnd = next
                            Task {
                                await saveQuietHours(
                                    enabled: quietEnabled, start: quietStart, end: next,
                                    rollback: (quietEnabled, quietStart, prev))
                            }
                        }
                    )
                ) {
                    ForEach(clockOptions(including: quietEnd), id: \.self) {
                        Text($0).font(GookoFont.bodyDigits).tag($0)
                    }
                } label: {
                    Text(L10n.t("notify.quietEnd"))
                        .font(GookoFont.body)
                        .frame(minHeight: 24)
                }
                .disabled(!canInteract)
            }
        }
    }

    private var timeSensitiveSection: some View {
        Section {
            Toggle(
                isOn: Binding(
                    get: { aiTimeSensitive },
                    set: { next in
                        let prev = aiTimeSensitive
                        aiTimeSensitive = next
                        Task { await saveTimeSensitive(next, rollback: prev) }
                    }
                )
            ) {
                SettingsRowLabel(title: L10n.t("notify.timeSensitive"), systemImage: "exclamationmark.bubble")
            }
            .disabled(!canInteract)
        } footer: {
            Text(L10n.t("notify.timeSensitiveFooter"))
                .font(GookoFont.meta)
        }
    }

    // MARK: - Actions

    private func saveTimeSensitive(_ next: Bool, rollback: Bool) async {
        timeSensitiveSaveGeneration += 1
        let gen = timeSensitiveSaveGeneration
        do {
            _ = try await appState.request(method: "save_settings", params: ["aiTimeSensitive": .bool(next)])
            if gen == timeSensitiveSaveGeneration { errorText = nil }
        } catch {
            if gen == timeSensitiveSaveGeneration {
                aiTimeSensitive = rollback
                errorText = error.localizedDescription
            }
        }
    }

    private func requestPushPermission() async {
        requestingPermission = true
        defer { requestingPermission = false }
        let granted = await appState.enablePushNotifications()
        if granted && pushSettingsLoaded && !pushEnabled {
            let prev = pushEnabled
            animateTransition { pushEnabled = true }
            await savePushSettings(
                enabled: true, alwaysPushToPhone: pushAlwaysToPhone, sessionAskUser: pushSessionAskUser,
                rollback: (prev, pushAlwaysToPhone, pushSessionAskUser))
        }
    }

    private func saveQuietHours(
        enabled nextEnabled: Bool,
        start nextStart: String,
        end nextEnd: String,
        rollback: (Bool, String, String)
    ) async {
        quietSaveGeneration += 1
        let gen = quietSaveGeneration
        do {
            _ = try await appState.request(
                method: "save_settings",
                params: [
                    "quietHours": .object([
                        "enabled": .bool(nextEnabled), "start": .string(nextStart), "end": .string(nextEnd),
                    ])
                ])
            if gen == quietSaveGeneration { errorText = nil }
        } catch {
            if gen == quietSaveGeneration {
                animateTransition {
                    quietEnabled = rollback.0
                    quietStart = rollback.1
                    quietEnd = rollback.2
                }
                errorText = error.localizedDescription
            }
        }
    }

    private func savePushSettings(
        enabled nextEnabled: Bool,
        alwaysPushToPhone nextAlways: Bool,
        sessionAskUser nextAsk: Bool,
        rollback: (Bool, Bool, Bool)
    ) async {
        pushSaveGeneration += 1
        let gen = pushSaveGeneration
        do {
            _ = try await appState.request(
                method: "save_settings",
                params: [
                    "push": .object([
                        "enabled": .bool(nextEnabled),
                        "alwaysPushToPhone": .bool(nextAlways),
                        "sessionAskUser": .bool(nextAsk),
                    ])
                ])
            if gen == pushSaveGeneration { errorText = nil }
        } catch {
            if gen == pushSaveGeneration {
                animateTransition {
                    pushEnabled = rollback.0
                    pushAlwaysToPhone = rollback.1
                    pushSessionAskUser = rollback.2
                }
                errorText = error.localizedDescription
            }
        }
    }

    private func sendTestPush() async {
        testPushResetTask?.cancel()
        testPushState = .sending
        do {
            var params: [String: JSONValue] = [:]
            if let deviceId = appState.pairing?.deviceId {
                params["deviceId"] = .string(deviceId)
            }
            let res = try await appState.request(method: "test_push", params: params)
            let sent = res?["sent"]?.intValue ?? 0
            let errors = (res?["errors"]?.arrayValue ?? []).compactMap(\.stringValue)
            if sent > 0 && errors.isEmpty {
                errorText = nil
                testPushState = .sent
                testPushSuccessTick += 1
                testPushResetTask = Task {
                    try? await Task.sleep(for: .seconds(2.2))
                    guard !Task.isCancelled else { return }
                    testPushState = .idle
                }
            } else {
                testPushState = .idle
                errorText = errors.isEmpty ? L10n.t("push.testFailed") : errors.joined(separator: "\n")
            }
        } catch {
            testPushState = .idle
            errorText = error.localizedDescription
        }
    }

    private func reload() async {
        defer { loading = false }
        await appState.pushManager.refreshAuthorizationStatus()
        do {
            if let settingsRes = try await appState.request(method: "get_settings", params: [:]) {
                loaded = true
                errorText = nil
                if let qh = settingsRes["quietHours"] {
                    quietEnabled = qh["enabled"]?.boolValue ?? quietEnabled
                    if let s = qh["start"]?.stringValue { quietStart = s }
                    if let e = qh["end"]?.stringValue { quietEnd = e }
                }
                if let value = settingsRes["aiTimeSensitive"]?.boolValue {
                    aiTimeSensitive = value
                }
                aiTimeSensitiveSupported = settingsRes["aiTimeSensitive"]?.boolValue != nil
                if let push = settingsRes["push"] {
                    pushEnabled = push["enabled"]?.boolValue ?? pushEnabled
                    pushAlwaysToPhone = push["alwaysPushToPhone"]?.boolValue ?? pushAlwaysToPhone
                    pushSessionAskUser = push["sessionAskUser"]?.boolValue ?? pushSessionAskUser
                    pushSettingsLoaded = true
                }
                if let pushConfig = settingsRes["pushConfig"] {
                    appState.pushManager.updateHostPushFromConfig(pushConfig)
                    await appState.reconcilePushRegistration()
                }
            }
        } catch {
            if let text = error.textUnlessCancelled { errorText = text }
        }
    }
}
