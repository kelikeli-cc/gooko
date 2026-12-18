import SwiftUI

/// "Later": until when a task is set aside, and one optional line on why. The times are worked out once, as the sheet
/// opens (`TaskParkTimes`); "No time" sets it aside until the person or its session brings it back.
struct TaskParkSheet: View {
    let task: TaskInfo
    let onPark: (_ until: Date?, _ note: String) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var note = ""
    @State private var picking = false
    @State private var picked: Date
    private let times: TaskParkTimes

    init(task: TaskInfo, onPark: @escaping (_ until: Date?, _ note: String) -> Void) {
        self.task = task
        self.onPark = onPark
        let times = TaskParkTimes.at(Date())
        self.times = times
        _picked = State(initialValue: times.tomorrowMorning)
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    TextField(L10n.t("tasks.parkNote"), text: $note)
                        .font(GookoFont.body)
                        .submitLabel(.done)
                } header: {
                    gookoSectionHeader(task.title)
                }
                Section {
                    if let later = times.laterToday {
                        choice(L10n.t("tasks.park.laterToday"), at: later)
                    }
                    choice(L10n.t("tasks.park.tomorrow"), at: times.tomorrowMorning)
                    choice(L10n.t("tasks.park.nextMonday"), at: times.nextMonday)
                    Button {
                        if reduceMotion {
                            picking.toggle()
                        } else {
                            withAnimation(.snappy(duration: 0.22)) { picking.toggle() }
                        }
                    } label: {
                        Text(L10n.t("tasks.park.pick"))
                            .font(GookoFont.body)
                            .foregroundStyle(.primary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    if picking {
                        DatePicker(
                            L10n.t("tasks.park.pick"), selection: $picked, in: Date()...,
                            displayedComponents: [.date, .hourAndMinute]
                        )
                        .datePickerStyle(.graphical)
                        .labelsHidden()
                        Button {
                            park(picked)
                        } label: {
                            Text(L10n.t("tasks.park.confirm"))
                                .font(GookoFont.bodyMedium)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                    }
                    Button {
                        park(nil)
                    } label: {
                        Text(L10n.t("tasks.park.noTime"))
                            .font(GookoFont.body)
                            .foregroundStyle(.primary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                }
            }
            .listStyle(.insetGrouped)
            .navigationTitle(L10n.t("tasks.parkTitle"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.t("common.cancel")) { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    /// One of the ready times: its name, and when that is.
    private func choice(_ title: String, at date: Date) -> some View {
        Button {
            park(date)
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(title)
                    .font(GookoFont.body)
                    .foregroundStyle(.primary)
                Spacer(minLength: 8)
                Text(TaskText.time(TaskParkTimes.millis(date)))
                    .font(GookoFont.secondaryDigits)
                    .foregroundStyle(.secondary)
            }
            .contentShape(Rectangle())
        }
    }

    private func park(_ until: Date?) {
        onPark(until, note)
        dismiss()
    }
}
