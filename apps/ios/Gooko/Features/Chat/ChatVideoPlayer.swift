import AVKit
import SwiftUI
import UIKit

/// A video a message shows (attached by the owner, or `![](/path.mp4)` from an agent).
struct ChatVideoInfo: Sendable, Hashable {
    let fileId: String
    let mediaType: String
    let durationMs: Int?
    let name: String

    init(fileId: String, mediaType: String, durationMs: Int?, name: String) {
        self.fileId = fileId
        self.mediaType = mediaType
        self.durationMs = durationMs
        self.name = name
    }

    init(_ file: FileObject) {
        self.init(fileId: file.id, mediaType: file.mediaType, durationMs: file.durationMs, name: file.name)
    }

    /// `0:46`, `12:05`, `1:02:03`.
    var lengthLabel: String? {
        guard let durationMs, durationMs > 0 else { return nil }
        let seconds = (Double(durationMs) / 1000).rounded()
        return Duration.seconds(seconds).formatted(
            .time(pattern: seconds < 3600 ? .minuteSecond : .hourMinuteSecond).locale(L10n.currentLocale))
    }
}

/// Plays a message's video full screen: fetched once from the host into the caches folder, then AVKit's player,
/// with sharing (save to Photos, AirDrop) once it is here.
@MainActor
enum ChatVideoPlayer {
    static func present(_ video: ChatVideoInfo, appState: AppState, from view: UIView) {
        guard let presenter = view.window?.topPresenter else { return }
        let controller = UIHostingController(rootView: ChatVideoScreen(video: video, appState: appState))
        controller.modalPresentationStyle = .overFullScreen
        controller.view.backgroundColor = .clear
        controller.overrideUserInterfaceStyle = .dark
        presenter.present(controller, animated: true)
    }
}

private struct ChatVideoScreen: View {
    let video: ChatVideoInfo
    let appState: AppState
    @Environment(\.dismiss) private var dismiss
    @State private var file: URL?
    @State private var player: AVPlayer?
    @State private var progress: Double = 0
    @State private var failure: String?
    @State private var retryNonce = 0
    @State private var dragOffsetY: CGFloat = 0

    private var dragFraction: Double {
        min(1, Double(abs(dragOffsetY)) / 240)
    }

    var body: some View {
        ZStack {
            Color.black.opacity(1 - dragFraction * 0.75).ignoresSafeArea()
            Group {
                if let player {
                    VideoPlayer(player: player)
                        .ignoresSafeArea(edges: .bottom)
                } else if let failure {
                    VStack(spacing: 14) {
                        Text(failure)
                            .font(GookoFont.secondary)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                            .padding(.horizontal, 32)
                        Button {
                            UIImpactFeedbackGenerator(style: .light).impactOccurred()
                            self.failure = nil
                            progress = 0
                            retryNonce += 1
                        } label: {
                            Label(L10n.t("common.retry"), systemImage: "arrow.clockwise")
                                .font(GookoFont.metaMedium)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 8)
                        }
                        .buttonStyle(.glass)
                        .buttonBorderShape(.capsule)
                    }
                } else {
                    VStack(spacing: 12) {
                        ProgressView(value: progress)
                            .progressViewStyle(.linear)
                            .frame(width: 160)
                            .tint(.white)
                        Text(L10n.t("media.videoLoading", Int(progress * 100)))
                            .font(GookoFont.metaDigits)
                            .foregroundStyle(.secondary)
                    }
                }
            }
            .offset(y: dragOffsetY)
            .scaleEffect(1 - dragFraction * 0.08)
        }
        .gesture(
            DragGesture(minimumDistance: 16)
                .onChanged { value in
                    guard abs(value.translation.height) > abs(value.translation.width) else { return }
                    dragOffsetY = value.translation.height
                }
                .onEnded { value in
                    if abs(value.translation.height) > 110 || abs(value.predictedEndTranslation.height) > 220 {
                        dismiss()
                    } else {
                        withAnimation(.snappy(duration: 0.22)) { dragOffsetY = 0 }
                    }
                }
        )
        .overlay(alignment: .top) {
            HStack {
                Button {
                    dismiss()
                } label: {
                    Image(systemName: "xmark")
                        .font(GookoFont.secondarySemibold)
                        .frame(width: 36, height: 36)
                }
                .buttonStyle(.glass)
                .buttonBorderShape(.circle)
                .accessibilityLabel(L10n.t("common.close"))
                Spacer()
                if let file {
                    ShareLink(item: file) {
                        Image(systemName: "square.and.arrow.up")
                            .font(GookoFont.secondarySemibold)
                            .frame(width: 36, height: 36)
                    }
                    .buttonStyle(.glass)
                    .buttonBorderShape(.circle)
                    .accessibilityLabel(L10n.t("media.shareVideoA11y"))
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .opacity(1 - dragFraction * 1.4)
        }
        .task(id: retryNonce) {
            do {
                let url = try await appState.videoFile(fileId: video.fileId, mediaType: video.mediaType) {
                    progress = $0
                }
                file = url
                // Sound plays with the silent switch on, as in Photos.
                try? AVAudioSession.sharedInstance().setCategory(.playback)
                let player = AVPlayer(url: url)
                self.player = player
                player.play()
            } catch {
                failure = error.textUnlessCancelled
            }
        }
        .onDisappear {
            guard let player else { return }
            player.pause()
            // Music another app was playing goes on. Off the main thread: it waits for the audio hardware.
            Task.detached(priority: .userInitiated) {
                try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            }
        }
    }
}

/// Drawn over a video's poster in the list: a play mark and the length.
final class ChatVideoBadge: UIView {
    private let play = UIImageView(image: UIImage(systemName: "play.fill"))
    private let disc = UIView()
    private let length = UILabel()

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        disc.backgroundColor = UIColor.black.withAlphaComponent(0.5)
        disc.layer.cornerRadius = 18
        play.tintColor = .white
        play.contentMode = .center
        play.preferredSymbolConfiguration = UIImage.SymbolConfiguration(pointSize: 14, weight: .bold)
        length.font = .monospacedDigitSystemFont(ofSize: 12, weight: .medium)
        length.textColor = .white
        length.textAlignment = .center
        length.backgroundColor = UIColor.black.withAlphaComponent(0.5)
        length.layer.cornerRadius = 4
        length.clipsToBounds = true
        [disc, play, length].forEach(addSubview)
        isHidden = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError() }

    func show(_ video: ChatVideoInfo?) {
        isHidden = video == nil
        length.text = video?.lengthLabel
        length.isHidden = length.text == nil
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let side: CGFloat = bounds.height < 100 ? 26 : 36
        disc.frame = CGRect(x: bounds.midX - side / 2, y: bounds.midY - side / 2, width: side, height: side)
        disc.layer.cornerRadius = side / 2
        play.frame = disc.frame
        let size = length.sizeThatFits(CGSize(width: bounds.width, height: 16))
        length.frame = CGRect(x: bounds.maxX - size.width - 16, y: bounds.maxY - 22, width: size.width + 10, height: 16)
    }
}
