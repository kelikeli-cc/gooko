import UIKit

// Opening a picture in the full-screen viewer, with every picture in the conversation to swipe through.

extension ChatHistoryController {
    func openImage(_ source: ChatImageSource, from sourceView: ChatImageNodeView) {
        presentImageViewer(source, from: sourceView)
    }

    fileprivate func collectGalleryItems() -> [ChatGalleryItem] {
        var items: [ChatGalleryItem] = []
        for row in rows {
            guard let layout = displayed[row.id] else { continue }
            var indexInRow = 0
            for node in layout.nodes {
                let images: [ChatImageNode] =
                    switch node {
                    case .image(_, let imageNode): [imageNode]
                    case .imageStrip(_, let stripNodes, _): stripNodes
                    default: []
                    }
                for imageNode in images {
                    if imageNode.video == nil, !imageNode.source.isPending {
                        items.append(ChatGalleryItem(rowId: row.id, indexInRow: indexInRow, source: imageNode.source))
                    }
                    indexInRow += 1
                }
            }
        }
        return items
    }

    fileprivate func imageNodeView(for item: ChatGalleryItem) -> ChatImageNodeView? {
        for cell in collectionView.visibleCells {
            guard let rowCell = cell as? ChatRowCell, rowCell.rowView.currentRowId == item.rowId else { continue }
            return rowCell.rowView.imageNode(atOrderIndex: item.indexInRow)
        }
        return nil
    }

    func presentImageViewer(_ source: ChatImageSource, from sourceView: ChatImageNodeView?) {
        let presenter = topMostPresenter()
        guard !(presenter is ChatImageViewerController) else { return }
        var items = collectGalleryItems()
        var initialIndex = 0
        if let sourceView {
            // Exact match by owning row and order index so duplicate identical images open at the exact tapped copy.
            var tappedLocation: (rowId: String, indexInRow: Int)?
            for cell in collectionView.visibleCells {
                guard let rowCell = cell as? ChatRowCell,
                    let idx = rowCell.rowView.orderIndex(of: sourceView)
                else { continue }
                tappedLocation = (rowCell.rowView.currentRowId, idx)
                break
            }
            if let tappedLocation,
                let exact = items.firstIndex(where: {
                    $0.rowId == tappedLocation.rowId && $0.indexInRow == tappedLocation.indexInRow
                })
            {
                initialIndex = exact
            } else if let byKey = items.firstIndex(where: { $0.source.cacheKey == source.cacheKey }) {
                initialIndex = byKey
            }
        } else if let byKey = items.firstIndex(where: { $0.source.cacheKey == source.cacheKey }) {
            initialIndex = byKey
        }
        if items.isEmpty {
            items = [ChatGalleryItem(source: source)]
            initialIndex = 0
        }
        let initial = sourceView?.currentImage ?? appState.fileCache.anyCachedImage(for: source.cacheKey)
        let viewer = ChatImageViewerController(
            appState: appState,
            items: items,
            initialIndex: initialIndex,
            initialImage: initial,
            sourceViewProvider: { [weak self] item in
                self?.imageNodeView(for: item)
            }
        )
        presenter.present(viewer, animated: false)
    }

    func topMostPresenter() -> UIViewController {
        view.window?.topPresenter ?? self
    }
}

extension UIWindow {
    /// The window the person is looking at, for SwiftUI, which has none at hand.
    static var current: UIWindow? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return (scenes.first { $0.activationState == .foregroundActive } ?? scenes.first)?.keyWindow
    }

    /// The controller on top of everything shown in this window: the one to present from.
    var topPresenter: UIViewController? {
        var top = rootViewController
        while let presented = top?.presentedViewController, !presented.isBeingDismissed { top = presented }
        return top
    }
}
