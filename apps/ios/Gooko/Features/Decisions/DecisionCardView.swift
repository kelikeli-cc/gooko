import SwiftUI

/// Dismissible medium/large sheet for `ask_user` decisions with thumb-friendly 52pt bottom action bar.
public struct DecisionSheetView: View {
    let batch: PendingDecisionBatch
    /// Sends the structured answers; returns why they did not go, or nil. The sheet closes only once they went.
    let onSubmit: ([AnsweredItem]) async -> String?
    /// For an update card (`batch.updateRequest`): approving starts the update; returns what to show when it did not.
    let onApproveUpdate: ((String) async -> String?)?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var isSubmitting = false
    @State private var submitError: String?
    /// Shown as written (not as answers that were not sent): why an approved update did not start.
    @State private var updateError: String?

    @State private var currentIndex = 0
    @State private var singleSelections: [String: String] = [:]
    @State private var multiSelections: [String: Set<String>] = [:]
    @State private var approvals: [String: Bool] = [:]
    @State private var customNotes: [String: String] = [:]
    @State private var skipped: Set<String> = []
    @State private var selectionTick = 0
    @State private var contentHeight: CGFloat = 240
    @State private var bottomBarHeight: CGFloat = 68
    @State private var selectedDetent: PresentationDetent = .height(372)

    public init(
        batch: PendingDecisionBatch, onSubmit: @escaping ([AnsweredItem]) async -> String?,
        onApproveUpdate: ((String) async -> String?)? = nil
    ) {
        self.batch = batch
        self.onSubmit = onSubmit
        self.onApproveUpdate = onApproveUpdate
    }

    private var currentQuestion: AskQuestion {
        batch.questions[min(currentIndex, max(0, batch.questions.count - 1))]
    }

    /// Hugs compact cards so a single-question sheet doesn't open with a tall empty void,
    /// while capping cleanly so taller multi-option cards stay scrollable and expandable to `.large`.
    private var fittedDetentHeight: CGFloat {
        min(max(ceil(contentHeight + bottomBarHeight + 64), 300), 540)
    }

    private func navigate(to nextIndex: Int) {
        withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) {
            currentIndex = nextIndex
        }
    }

    public var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if batch.questions.count > 1 || currentQuestion.multiSelect {
                        HStack(spacing: 8) {
                            if batch.questions.count > 1 {
                                Text(L10n.t("decision.progress", currentIndex + 1, batch.questions.count))
                                    .font(GookoFont.metaDigitsMedium)
                                    .foregroundStyle(.secondary)
                            }
                            if currentQuestion.multiSelect {
                                Text(L10n.t("decision.multiSelect"))
                                    .font(GookoFont.meta)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer(minLength: 0)
                        }
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        Text(currentQuestion.question)
                            .font(GookoFont.bodyMedium)
                            .foregroundStyle(.primary)
                            .lineSpacing(3)
                            .fixedSize(horizontal: false, vertical: true)

                        if let context = currentQuestion.context {
                            Text(context)
                                .font(GookoFont.secondary)
                                .foregroundStyle(.secondary)
                                .lineSpacing(2)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }

                    if !currentQuestion.facts.isEmpty {
                        Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 8) {
                            ForEach(Array(currentQuestion.facts.enumerated()), id: \.offset) { _, fact in
                                GridRow {
                                    Text(fact.label)
                                        .font(GookoFont.meta)
                                        .foregroundStyle(.secondary)
                                        .fixedSize(horizontal: false, vertical: true)
                                        .frame(maxWidth: 110, alignment: .leading)
                                        .gridColumnAlignment(.leading)
                                    Text(fact.value)
                                        .font(GookoFont.meta)
                                        .foregroundStyle(.primary)
                                        .multilineTextAlignment(.leading)
                                        .fixedSize(horizontal: false, vertical: true)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .textSelection(.enabled)
                                }
                            }
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 12)
                        .background(
                            Color(.secondarySystemBackground),
                            in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    }

                    if currentQuestion.kind == .approval {
                        approvalControls(for: currentQuestion)
                    } else {
                        optionControls(for: currentQuestion)
                    }

                    if currentQuestion.kind == .decision {
                        TextField(
                            L10n.t("decision.notePlaceholder"),
                            text: Binding(
                                get: { customNotes[currentQuestion.id] ?? "" },
                                set: { newValue in
                                    customNotes[currentQuestion.id] = newValue
                                    if !newValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                        skipped.remove(currentQuestion.id)
                                    }
                                }
                            ), axis: .vertical
                        )
                        .lineLimit(1...4)
                        .font(GookoFont.body)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 11)
                        .background(
                            Color(.secondarySystemBackground),
                            in: RoundedRectangle(cornerRadius: 14, style: .continuous)
                        )
                        .disabled(isSubmitting)
                    }
                }
                .padding(.horizontal, 20)
                .padding(.top, 8)
                .padding(.bottom, 14)
                .onGeometryChange(for: CGFloat.self) { proxy in
                    proxy.size.height
                } action: { newHeight in
                    if newHeight > 0, abs(newHeight - contentHeight) > 2 {
                        contentHeight = newHeight
                    }
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(currentQuestion.header ?? L10n.t("decision.defaultTitle"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L10n.t("common.later")) { dismiss() }
                        .disabled(isSubmitting)
                }
            }
            .safeAreaInset(edge: .bottom) {
                let actionFill = Color(uiColor: ChatPalette.composerActionFill)
                let actionLabel = Color(uiColor: ChatPalette.composerActionIcon)
                let canAdvance = hasAnswer(for: currentQuestion)
                let canSubmit = !isSubmitting && allAnswered

                VStack(spacing: 8) {
                    if let failure = updateError ?? submitError.map({ L10n.t("decision.submitFailed", $0) }) {
                        Text(failure)
                            .font(GookoFont.meta)
                            .foregroundStyle(.primary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    HStack(spacing: 10) {
                        if batch.questions.count > 1 && currentIndex > 0 {
                            Button {
                                navigate(to: currentIndex - 1)
                            } label: {
                                Text(L10n.t("decision.prev"))
                                    .font(GookoFont.secondarySemibold)
                                    .frame(minHeight: GookoButton.sheetMinHeight)
                                    .padding(.horizontal, 14)
                                    .contentShape(Capsule())
                            }
                            .buttonStyle(.glass)
                            .disabled(isSubmitting)
                        }

                        let isSkipped = skipped.contains(currentQuestion.id)
                        Button {
                            skipCurrentQuestion()
                        } label: {
                            Text(isSkipped ? L10n.t("decision.skipped") : L10n.t("common.skip"))
                                .font(GookoFont.secondarySemibold)
                                .foregroundStyle(isSkipped ? .primary : .secondary)
                                .frame(minHeight: GookoButton.sheetMinHeight)
                                .padding(.horizontal, 14)
                                .contentShape(Capsule())
                        }
                        .buttonStyle(.glass)
                        .disabled(isSubmitting)
                        .accessibilityAddTraits(isSkipped ? .isSelected : [])

                        if currentIndex < batch.questions.count - 1 {
                            Button {
                                navigate(to: currentIndex + 1)
                            } label: {
                                Text(L10n.t("decision.next"))
                                    .font(GookoFont.secondarySemibold)
                                    .foregroundStyle(canAdvance ? actionLabel : actionLabel.opacity(0.45))
                                    .frame(maxWidth: .infinity)
                                    .frame(minHeight: GookoButton.sheetMinHeight)
                                    .contentShape(Capsule())
                            }
                            .buttonStyle(.glassProminent)
                            .tint(actionFill)
                            .disabled(!canAdvance || isSubmitting)
                        } else {
                            Button {
                                submitAll()
                            } label: {
                                Group {
                                    if isSubmitting {
                                        ProgressView()
                                            .tint(actionLabel)
                                    } else {
                                        Text(L10n.t("decision.submit"))
                                            .font(GookoFont.secondarySemibold)
                                            .foregroundStyle(canSubmit ? actionLabel : actionLabel.opacity(0.45))
                                    }
                                }
                                .frame(maxWidth: .infinity)
                                .frame(minHeight: GookoButton.sheetMinHeight)
                                .contentShape(Capsule())
                            }
                            .buttonStyle(.glassProminent)
                            .tint(actionFill)
                            .disabled(!canSubmit)
                        }
                    }
                }
                .padding(.horizontal, 20)
                .padding(.top, 6)
                .padding(.bottom, 10)
                .onGeometryChange(for: CGFloat.self) { proxy in
                    proxy.size.height
                } action: { newHeight in
                    if newHeight > 0, abs(newHeight - bottomBarHeight) > 2 {
                        bottomBarHeight = newHeight
                    }
                }
            }
            .sensoryFeedback(.selection, trigger: selectionTick)
            .onChange(of: fittedDetentHeight) { _, newHeight in
                if selectedDetent != .large {
                    selectedDetent = .height(newHeight)
                }
            }
            .onChange(of: batch.callId) { _, _ in
                currentIndex = 0
                isSubmitting = false
                submitError = nil
                updateError = nil
                singleSelections = [:]
                multiSelections = [:]
                approvals = [:]
                customNotes = [:]
                skipped = []
            }
        }
        .presentationDetents([.height(fittedDetentHeight), .large], selection: $selectedDetent)
        .presentationDragIndicator(.visible)
    }

    @ViewBuilder
    private func approvalControls(for question: AskQuestion) -> some View {
        let choice = approvals[question.id]
        HStack(spacing: 10) {
            Button {
                skipped.remove(question.id)
                approvals[question.id] = true
                selectionTick += 1
            } label: {
                Label(
                    L10n.t("decision.approve"),
                    systemImage: choice == true ? "checkmark.circle.fill" : "checkmark.circle"
                )
                .font(GookoFont.secondaryMedium)
                .foregroundStyle(.primary)
                .frame(maxWidth: .infinity)
                .frame(minHeight: 44)
                .background(
                    choice == true ? Color(.tertiarySystemFill) : Color(.secondarySystemBackground),
                    in: RoundedRectangle(cornerRadius: 14, style: .continuous)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 14, style: .continuous)
                        .strokeBorder(choice == true ? Color.primary.opacity(0.45) : .clear, lineWidth: 1.5)
                )
            }
            .buttonStyle(.pressable)
            .disabled(isSubmitting)
            .accessibilityAddTraits(choice == true ? .isSelected : [])

            Button {
                skipped.remove(question.id)
                approvals[question.id] = false
                selectionTick += 1
            } label: {
                Label(L10n.t("decision.decline"), systemImage: choice == false ? "xmark.circle.fill" : "xmark.circle")
                    .font(GookoFont.secondaryMedium)
                    .foregroundStyle(.primary)
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: 44)
                    .background(
                        choice == false ? Color(.tertiarySystemFill) : Color(.secondarySystemBackground),
                        in: RoundedRectangle(cornerRadius: 14, style: .continuous)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .strokeBorder(choice == false ? Color.primary.opacity(0.45) : .clear, lineWidth: 1.5)
                    )
            }
            .buttonStyle(.pressable)
            .disabled(isSubmitting)
            .accessibilityAddTraits(choice == false ? .isSelected : [])
        }
    }

    @ViewBuilder
    private func optionControls(for question: AskQuestion) -> some View {
        VStack(spacing: 8) {
            ForEach(question.options) { option in
                let isSelected = isOptionSelected(option.id, in: question)
                Button {
                    toggleOption(option.id, in: question)
                    selectionTick += 1
                } label: {
                    HStack(alignment: .top, spacing: 11) {
                        Image(systemName: selectionIcon(selected: isSelected, multi: question.multiSelect))
                            .font(GookoFont.body)
                            .foregroundStyle(isSelected ? .primary : .secondary)
                            .padding(.top, 2)

                        VStack(alignment: .leading, spacing: 3) {
                            if option.recommended {
                                ViewThatFits(in: .horizontal) {
                                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                                        Text(option.title)
                                            .font(GookoFont.secondaryMedium)
                                            .foregroundStyle(.primary)
                                            .fixedSize(horizontal: true, vertical: false)
                                        recommendedBadge(isSelected: isSelected)
                                    }
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(option.title)
                                            .font(GookoFont.secondaryMedium)
                                            .foregroundStyle(.primary)
                                            .fixedSize(horizontal: false, vertical: true)
                                        recommendedBadge(isSelected: isSelected)
                                    }
                                }
                            } else {
                                Text(option.title)
                                    // One weight either way: the mark and the fill say it's chosen, and the text doesn't shift.
                                    .font(GookoFont.secondaryMedium)
                                    .foregroundStyle(.primary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            if let summary = option.summary {
                                Text(summary)
                                    .font(GookoFont.meta)
                                    .foregroundStyle(.secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 11)
                    .frame(maxWidth: .infinity, minHeight: 46, alignment: .leading)
                    .background(
                        isSelected ? Color(.tertiarySystemFill) : Color(.secondarySystemBackground),
                        in: RoundedRectangle(cornerRadius: 14, style: .continuous)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .strokeBorder(isSelected ? Color.primary.opacity(0.35) : .clear, lineWidth: 1.5)
                    )
                }
                .buttonStyle(.pressable)
                .disabled(isSubmitting)
                .accessibilityAddTraits(isSelected ? .isSelected : [])
            }
        }
    }

    private func recommendedBadge(isSelected: Bool) -> some View {
        Text(L10n.t("decision.recommended"))
            .font(GookoFont.badgeMedium)
            .foregroundStyle(.secondary)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(
                isSelected ? Color(.secondarySystemBackground) : Color(.tertiarySystemFill),
                in: Capsule()
            )
            .fixedSize()
    }

    private func selectionIcon(selected: Bool, multi: Bool) -> String {
        if multi {
            return selected ? "checkmark.square.fill" : "square"
        }
        return selected ? "largecircle.fill.circle" : "circle"
    }

    private func isOptionSelected(_ optionId: String, in question: AskQuestion) -> Bool {
        if question.multiSelect {
            return multiSelections[question.id]?.contains(optionId) == true
        }
        return singleSelections[question.id] == optionId
    }

    private func toggleOption(_ optionId: String, in question: AskQuestion) {
        skipped.remove(question.id)
        if question.multiSelect {
            var set = multiSelections[question.id] ?? []
            if set.contains(optionId) { set.remove(optionId) } else { set.insert(optionId) }
            multiSelections[question.id] = set
        } else {
            singleSelections[question.id] = optionId
        }
    }

    private func skipCurrentQuestion() {
        let qid = currentQuestion.id
        singleSelections.removeValue(forKey: qid)
        multiSelections.removeValue(forKey: qid)
        approvals.removeValue(forKey: qid)
        customNotes.removeValue(forKey: qid)
        skipped.insert(qid)
        selectionTick += 1
        if currentIndex < batch.questions.count - 1 {
            navigate(to: currentIndex + 1)
        } else if allAnswered {
            submitAll()
        }
    }

    private func hasAnswer(for question: AskQuestion) -> Bool {
        if skipped.contains(question.id) { return true }
        if question.kind == .approval {
            return approvals[question.id] != nil
        }
        let note = (customNotes[question.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !note.isEmpty { return true }
        if question.multiSelect {
            return !(multiSelections[question.id]?.isEmpty ?? true)
        }
        return singleSelections[question.id] != nil
    }

    private var allAnswered: Bool {
        batch.questions.allSatisfy(hasAnswer(for:))
    }

    private func submitAll() {
        let pairs: [(question: AskQuestion, answer: AskDecisionAnswer)] = batch.questions.compactMap { q in
            if skipped.contains(q.id) {
                return (q, .skip)
            }
            if q.kind == .approval {
                guard let approved = approvals[q.id] else { return nil }
                return (q, approved ? .approve : .decline)
            }
            let note = (customNotes[q.id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if q.multiSelect {
                let ids = q.options.map(\.id).filter { multiSelections[q.id]?.contains($0) == true }
                return (q, .choice(options: ids, text: note.isEmpty ? nil : note))
            }
            return (q, .choice(option: singleSelections[q.id], text: note.isEmpty ? nil : note))
        }
        // Once this one is on its way the next card may take its place here: the answer is not about that one.
        let sent = batch.callId
        if let request = batch.updateRequest, let onApproveUpdate, pairs.contains(where: { $0.answer == .approve }) {
            guard !isSubmitting else { return }
            isSubmitting = true
            (submitError, updateError) = (nil, nil)
            Task {
                let error = await onApproveUpdate(request)
                guard batch.callId == sent else { return }
                isSubmitting = false
                if let error { updateError = error } else { dismiss() }
            }
            return
        }
        let items = DecisionParser.buildAnswerItems(pairs: pairs)
        guard !items.isEmpty, !isSubmitting else { return }
        isSubmitting = true
        (submitError, updateError) = (nil, nil)
        Task {
            let error = await onSubmit(items)
            guard batch.callId == sent else { return }
            isSubmitting = false
            // Not sent: the answers stay here to send again.
            if let error { submitError = error } else { dismiss() }
        }
    }
}
