import UIKit

/// Stacks rows top-to-bottom by their precomputed heights (oldest at index 0, newest at the end).
///
/// Upright coordinates keep UIKit's native `UIContextMenuInteraction`, scrollbar, `scrollsToTop`, and hit-testing free
/// of `scaleY = -1` transform bugs, while older history prepends preserve position via atomic `bounds.origin.y` shift.
final class ChatListLayout: UICollectionViewLayout {
    var heights: [CGFloat] = []
    /// Space above row i (between row i - 1 and row i; index 0 is ignored).
    var gaps: [CGFloat] = []
    /// Where the offset goes during a batch update (rows inserted or deleted): where the reader's anchor lands, so UIKit
    /// keeps visible cells mounted in place.
    var pendingTargetY: CGFloat?
    private var frames: [CGRect] = []
    private var contentHeight: CGFloat = 0

    /// Each row's top and the content height, as `prepare()` will lay them out.
    static func tops(heights: [CGFloat], gaps: [CGFloat]) -> (rows: [CGFloat], content: CGFloat) {
        var tops: [CGFloat] = []
        tops.reserveCapacity(heights.count)
        var y: CGFloat = 0
        for index in heights.indices {
            if index > 0, index < gaps.count { y += gaps[index] }
            tops.append(y)
            y += heights[index]
        }
        return (tops, y)
    }

    override func prepare() {
        super.prepare()
        let width = collectionView?.bounds.width ?? 0
        frames.removeAll(keepingCapacity: true)
        var y: CGFloat = 0
        for index in heights.indices {
            if index > 0, index < gaps.count { y += gaps[index] }
            frames.append(CGRect(x: 0, y: y, width: width, height: heights[index]))
            y += heights[index]
        }
        contentHeight = y
    }

    override var collectionViewContentSize: CGSize {
        CGSize(width: collectionView?.bounds.width ?? 0, height: contentHeight)
    }

    func frame(at index: Int) -> CGRect? {
        frames.indices.contains(index) ? frames[index] : nil
    }

    override func layoutAttributesForElements(in rect: CGRect) -> [UICollectionViewLayoutAttributes]? {
        guard !frames.isEmpty else { return [] }
        // First frame whose maxY reaches the rect (frames are sorted by y).
        var low = 0
        var high = frames.count
        while low < high {
            let mid = (low + high) / 2
            if frames[mid].maxY < rect.minY { low = mid + 1 } else { high = mid }
        }
        var out: [UICollectionViewLayoutAttributes] = []
        var index = low
        while index < frames.count, frames[index].minY <= rect.maxY {
            let attributes = UICollectionViewLayoutAttributes(forCellWith: IndexPath(item: index, section: 0))
            attributes.frame = frames[index]
            out.append(attributes)
            index += 1
        }
        return out
    }

    override func layoutAttributesForItem(at indexPath: IndexPath) -> UICollectionViewLayoutAttributes? {
        guard frames.indices.contains(indexPath.item) else { return nil }
        let attributes = UICollectionViewLayoutAttributes(forCellWith: indexPath)
        attributes.frame = frames[indexPath.item]
        return attributes
    }

    override func targetContentOffset(forProposedContentOffset proposedContentOffset: CGPoint) -> CGPoint {
        guard let y = pendingTargetY else { return proposedContentOffset }
        return CGPoint(x: proposedContentOffset.x, y: y)
    }

    override func shouldInvalidateLayout(forBoundsChange newBounds: CGRect) -> Bool {
        newBounds.width != (collectionView?.bounds.width ?? 0)
    }
}
