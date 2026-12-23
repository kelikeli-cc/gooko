import PhotosUI
import SwiftUI

/// The whole photo library, opened by the composer once the attach sheet has closed. The system picker shows the
/// photos, without its own bar; this sheet's toolbar closes it or adds what is chosen straight to the composer.
struct LibraryPicker: View {
    let selection: PhotoSelection
    let onAdd: (PhotoSelection) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var items: [PhotosPickerItem]

    init(selection: PhotoSelection, onAdd: @escaping (PhotoSelection) -> Void) {
        self.selection = selection
        self.onAdd = onAdd
        _items = State(initialValue: selection.preselected)
    }

    /// What the composer gets: the photos the attach sheet had chosen, changed by what is chosen here.
    private var result: PhotoSelection {
        var result = selection
        result.applyPicker(items)
        return result
    }

    var body: some View {
        NavigationStack {
            PhotosPicker(
                selection: $items,
                maxSelectionCount: max(1, selection.pickerLimit),
                selectionBehavior: .continuousAndOrdered,
                matching: .any(of: [.images, .videos]),
                photoLibrary: .shared()
            ) {
                EmptyView()
            }
            .photosPickerStyle(.inline)
            .photosPickerDisabledCapabilities([.search, .collectionNavigation, .selectionActions])
            // Its own bar (Photos, Collections, a second confirm) gives way to this sheet's toolbar.
            .photosPickerAccessoryVisibility(.hidden, edges: .top)
            .removePickerLocation()
            .ignoresSafeArea(edges: .bottom)
            .navigationTitle(L10n.t("attach.media"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(role: .close) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    let confirmed = result
                    ConfirmButton(title: L10n.t("common.add"), systemImage: "checkmark") { onAdd(confirmed) }
                        .disabled(confirmed.confirmationTitle == nil)
                }
            }
        }
    }
}

extension View {
    @ViewBuilder
    func removePickerLocation() -> some View {
        if #available(iOS 27, *) {
            photosPickerMetadataOptions(.removeLocation)
        } else {
            self
        }
    }
}
