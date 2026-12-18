import Capacitor
import Foundation
import WebKit

/// The YouTube player for Knowledge Base articles.
///
/// YouTube refuses to play an embed whose page has no web address (error
/// 153), and the app's pages are served from capacitor://. So the player is a
/// separate web view laid over the app's page, loading a small player page
/// whose base address is https://basshub.app/. Nothing is fetched from that
/// address: it only becomes the referrer YouTube sees.
///
/// The web side draws the player's frame and title bar, and tells this plugin
/// where the video area is, in the page's CSS pixels (the same as points
/// here, because the app's page is never zoomed).
@objc(YouTubePlayerPlugin)
public class YouTubePlayerPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "YouTubePlayerPlugin"
    public let jsName = "YouTubePlayer"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "play", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "place", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "close", returnType: CAPPluginReturnPromise)
    ]

    private static let baseURL = URL(string: "https://basshub.app/")!

    private var player: WKWebView?
    private var loadedVideo: String?

    /// Plays `videoId` from `start` seconds in the given frame. The same video
    /// seeks; another one loads in its place.
    @objc func play(_ call: CAPPluginCall) {
        guard let videoId = call.getString("videoId"), Self.isVideoId(videoId) else {
            call.reject("Not a YouTube video ID")
            return
        }
        let start = max(0, call.getInt("start") ?? 0)
        let frame = Self.frame(from: call)
        DispatchQueue.main.async {
            let view = self.playerView()
            if let frame { view.frame = frame }
            view.isHidden = call.getBool("hidden") ?? false
            if self.loadedVideo == videoId {
                view.evaluateJavaScript("seek(\(start))")
            } else {
                self.loadedVideo = videoId
                view.loadHTMLString(Self.page(videoId: videoId, start: start), baseURL: Self.baseURL)
            }
            call.resolve()
        }
    }

    /// Moves the player, or hides it while something covers its place.
    @objc func place(_ call: CAPPluginCall) {
        let frame = Self.frame(from: call)
        let hidden = call.getBool("hidden") ?? false
        DispatchQueue.main.async {
            if let player = self.player {
                if let frame { player.frame = frame }
                player.isHidden = hidden
            }
            call.resolve()
        }
    }

    @objc func close(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.player?.stopLoading()
            self.player?.removeFromSuperview()
            self.player = nil
            self.loadedVideo = nil
            call.resolve()
        }
    }

    private func playerView() -> WKWebView {
        if let player { return player }
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        // The tap that opened the player was in the app's page, not this one,
        // so autoplay has to be allowed outright.
        config.mediaTypesRequiringUserActionForPlayback = []
        let view = WKWebView(frame: .zero, configuration: config)
        view.isOpaque = false
        view.backgroundColor = .black
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        // The video area is the bottom of a card with 12px corners and a 1px border.
        view.layer.cornerRadius = 11
        view.layer.maskedCorners = [.layerMinXMaxYCorner, .layerMaxXMaxYCorner]
        view.clipsToBounds = true
        // Above the app's page, which scrolls inside its own content.
        bridge?.webView?.addSubview(view)
        player = view
        return view
    }

    private static func frame(from call: CAPPluginCall) -> CGRect? {
        guard let x = call.getDouble("x"), let y = call.getDouble("y"),
              let width = call.getDouble("width"), let height = call.getDouble("height") else { return nil }
        return CGRect(x: x, y: y, width: width, height: height)
    }

    /// YouTube IDs are 11 characters of [A-Za-z0-9_-]; checking keeps the
    /// value safe to put in the page below.
    private static func isVideoId(_ id: String) -> Bool {
        id.count == 11 && id.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }
    }

    private static func page(videoId: String, start: Int) -> String {
        """
        <!doctype html>
        <html><head>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <style>html, body { margin: 0; height: 100%; background: #000; } #player { width: 100%; height: 100%; }</style>
        </head><body>
        <div id="player"></div>
        <script>
        var player = null, ready = false, pending = null;
        function onYouTubeIframeAPIReady() {
          player = new YT.Player('player', {
            videoId: '\(videoId)',
            playerVars: { start: \(start), autoplay: 1, playsinline: 1, rel: 0 },
            events: { onReady: function (e) {
              ready = true;
              if (pending !== null) { seek(pending); pending = null; } else { e.target.playVideo(); }
            } }
          });
        }
        function seek(t) {
          if (!ready) { pending = t; return; }
          player.seekTo(t, true);
          player.playVideo();
        }
        </script>
        <script src="https://www.youtube.com/iframe_api"></script>
        </body></html>
        """
    }
}
