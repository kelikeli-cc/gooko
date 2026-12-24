import Intents
import SwiftUI
import UIKit

/// The share extension's entry: hosts `ShareView` and speaks to the system for it.
final class ShareViewController: UIViewController {
    private var model: ShareModel?

    override func viewDidLoad() {
        super.viewDidLoad()
        let shared = SharedAssistants.load()
        if let language = shared.flatMap({ AppLanguageSetting(rawValue: $0.language) }) {
            AppLanguage.shared.setting = language
        }
        let model = ShareModel(
            assistants: shared?.assistants ?? [],
            openGooko: { [weak self] in await self?.openGooko($0) ?? false },
            finish: { [weak self] in self?.extensionContext?.completeRequest(returningItems: nil) })
        self.model = model
        let page = UIHostingController(rootView: ShareView(model: model) { [weak self] in self?.cancel() })
        addChild(page)
        page.view.frame = view.bounds
        page.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(page.view)
        page.didMove(toParent: self)
    }

    /// Only now: opening Gooko, which a suggested assistant may do at once, needs the window.
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        model?.start(
            extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? [],
            suggested: (extensionContext?.intent as? INSendMessageIntent)?.conversationIdentifier)
    }

    /// Also when the sheet is swiped away.
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        model?.abandon()
    }

    private func cancel() {
        extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
    }

    /// The scene's own `open`: a share extension has no promised way to open its app (`NSExtensionContext.open` does
    /// nothing here), so this may stop working. What was shared is in the inbox by then, and the page says so.
    private func openGooko(_ conversationId: String) async -> Bool {
        var url = URLComponents()
        url.scheme = "gooko"
        url.host = "conversation"
        url.path = "/\(conversationId)"
        guard let scene = view.window?.windowScene, let link = url.url else { return false }
        return await scene.open(link, options: nil)
    }
}
