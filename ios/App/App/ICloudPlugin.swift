import Capacitor
import Foundation

/// The app's iCloud Drive folder: `Documents/` inside the container
/// `iCloud.com.richfredericks.basshub`. Files are moved by path, never through
/// the web view: a database copy is about 1.5 MB, and base64 would triple it.
///
/// Every method works on paths relative to that folder. Reads and writes go
/// through NSFileCoordinator, as iCloud requires, and a read first downloads
/// a file that isn't on this device yet.
struct ICloudFile {
    let path: String
    let size: Int?
    let modified: Date?
    let downloaded: Bool

    var json: [String: Any] {
        [
            "path": path,
            "size": size.map { $0 as Any } ?? NSNull(),
            "modified": modified.map { $0.timeIntervalSince1970 * 1000 as Any } ?? NSNull(),
            "downloaded": downloaded
        ]
    }
}

enum ICloudError: LocalizedError {
    case signedOut
    case noContainer
    case badPath(String)
    case timeout(String)
    case failed(String)

    var errorDescription: String? {
        switch self {
        case .signedOut: return "iCloud Drive is off or this device isn't signed in to iCloud."
        case .noContainer: return "The app's iCloud folder isn't available."
        case .badPath(let p): return "Not a path inside the iCloud folder: \(p)"
        case .timeout(let p): return "iCloud didn't finish downloading \(p) in time."
        case .failed(let m): return m
        }
    }
}

final class ICloudFolder {
    static let containerId = "iCloud.com.richfredericks.basshub"

    private var cachedRoot: URL?
    private var query: NSMetadataQuery?
    private var observers: [NSObjectProtocol] = []

    /// The folder's URL, creating `Documents/` if needed. Blocks, because the
    /// first call can take a while: call it off the main thread.
    func root() throws -> URL {
        if let cachedRoot { return cachedRoot }
        guard FileManager.default.ubiquityIdentityToken != nil else { throw ICloudError.signedOut }
        guard let container = FileManager.default.url(forUbiquityContainerIdentifier: Self.containerId) else {
            throw ICloudError.noContainer
        }
        let docs = container.appendingPathComponent("Documents", isDirectory: true)
        try FileManager.default.createDirectory(at: docs, withIntermediateDirectories: true)
        cachedRoot = docs
        return docs
    }

    private func url(_ path: String) throws -> URL {
        let parts = path.split(separator: "/", omittingEmptySubsequences: true)
        if parts.isEmpty || parts.contains("..") || path.hasPrefix("/") { throw ICloudError.badPath(path) }
        return try root().appendingPathComponent(parts.joined(separator: "/"))
    }

    // MARK: Listing

    /// Files directly inside `dir` ("" for the top). A file that hasn't been
    /// downloaded can show up as a hidden `.name.icloud` stub: it is listed
    /// under its real name, with `downloaded: false`.
    func list(_ dir: String) throws -> [ICloudFile] {
        let base = dir.isEmpty ? try root() : try url(dir)
        guard FileManager.default.fileExists(atPath: base.path) else { return [] }
        let names = try FileManager.default.contentsOfDirectory(atPath: base.path)
        var files: [ICloudFile] = []
        for name in names {
            var real = name
            if name.hasPrefix(".") && name.hasSuffix(".icloud") {
                real = String(name.dropFirst().dropLast(".icloud".count))
            } else if name.hasPrefix(".") {
                continue
            }
            let item = base.appendingPathComponent(real)
            let keys: Set<URLResourceKey> = [
                .fileSizeKey, .contentModificationDateKey, .isDirectoryKey, .ubiquitousItemDownloadingStatusKey
            ]
            let values = try? item.resourceValues(forKeys: keys)
            if values?.isDirectory == true { continue }
            let status = values?.ubiquitousItemDownloadingStatus
            let stub = real != name
            let downloaded = !stub && (status == nil || status == .current || status == .downloaded)
            let prefix = dir.isEmpty ? "" : dir + "/"
            files.append(ICloudFile(path: prefix + real, size: values?.fileSize, modified: values?.contentModificationDate, downloaded: downloaded))
        }
        return files.sorted { $0.path < $1.path }
    }

    // MARK: Downloading

    /// Asks iCloud for the file and waits until it is on this device.
    func download(_ path: String, timeout: TimeInterval = 60) throws {
        let item = try url(path)
        let deadline = Date().addingTimeInterval(timeout)
        var requested = false
        while true {
            let fresh = URL(fileURLWithPath: item.path)
            let values = try? fresh.resourceValues(forKeys: [.ubiquitousItemDownloadingStatusKey, .ubiquitousItemDownloadingErrorKey])
            let stubPath = item.deletingLastPathComponent().appendingPathComponent("." + item.lastPathComponent + ".icloud").path
            let isStub = FileManager.default.fileExists(atPath: stubPath)
            if !isStub, FileManager.default.fileExists(atPath: item.path),
               values?.ubiquitousItemDownloadingStatus == nil
                || values?.ubiquitousItemDownloadingStatus == .current
                || values?.ubiquitousItemDownloadingStatus == .downloaded {
                return
            }
            if let err = values?.ubiquitousItemDownloadingError { throw ICloudError.failed(err.localizedDescription) }
            if !requested {
                try FileManager.default.startDownloadingUbiquitousItem(at: item)
                requested = true
            }
            if Date() > deadline { throw ICloudError.timeout(path) }
            Thread.sleep(forTimeInterval: 0.25)
        }
    }

    // MARK: Reading and writing

    /// Copies the file to a temporary file in this app and returns that path.
    func fetch(_ path: String) throws -> String {
        try download(path)
        let item = try url(path)
        let tmp = FileManager.default.temporaryDirectory
            .appendingPathComponent("icloud-" + UUID().uuidString + "-" + item.lastPathComponent)
        var coordinationError: NSError?
        var copyError: Error?
        NSFileCoordinator(filePresenter: nil).coordinate(readingItemAt: item, options: [], error: &coordinationError) { readable in
            do { try FileManager.default.copyItem(at: readable, to: tmp) } catch { copyError = error }
        }
        if let error = coordinationError ?? copyError as NSError? { throw error }
        return tmp.path
    }

    /// Replaces (or creates) the file with the contents of a local file.
    /// The new contents are staged next to the target by the system and swapped
    /// in atomically, so another device never sees half a file.
    func put(_ path: String, from source: String) throws {
        let item = try url(path)
        try FileManager.default.createDirectory(at: item.deletingLastPathComponent(), withIntermediateDirectories: true)
        let sourceURL = URL(fileURLWithPath: source)
        var coordinationError: NSError?
        var writeError: Error?
        NSFileCoordinator(filePresenter: nil).coordinate(writingItemAt: item, options: .forReplacing, error: &coordinationError) { writable in
            do {
                let fm = FileManager.default
                let staging = try fm.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: writable, create: true)
                let staged = staging.appendingPathComponent(writable.lastPathComponent)
                try fm.copyItem(at: sourceURL, to: staged)
                if fm.fileExists(atPath: writable.path) {
                    _ = try fm.replaceItemAt(writable, withItemAt: staged)
                } else {
                    try fm.moveItem(at: staged, to: writable)
                }
                try? fm.removeItem(at: staging)
            } catch { writeError = error }
        }
        if let error = coordinationError ?? writeError as NSError? { throw error }
    }

    func remove(_ path: String) throws {
        let item = try url(path)
        var coordinationError: NSError?
        var removeError: Error?
        NSFileCoordinator(filePresenter: nil).coordinate(writingItemAt: item, options: .forDeleting, error: &coordinationError) { writable in
            do { try FileManager.default.removeItem(at: writable) } catch { removeError = error }
        }
        if let error = coordinationError ?? removeError as NSError? { throw error }
    }

    // MARK: Watching

    /// Calls `onChange` with the whole file list whenever iCloud reports a
    /// change, and once when the first scan is done. Stays on until `stopWatching`.
    func startWatching(_ onChange: @escaping ([ICloudFile]) -> Void) {
        DispatchQueue.main.async {
            self.stopWatchingNow()
            let query = NSMetadataQuery()
            query.searchScopes = [NSMetadataQueryUbiquitousDocumentsScope]
            query.predicate = NSPredicate(format: "%K LIKE '*'", NSMetadataItemFSNameKey)
            let report: (Notification) -> Void = { [weak self] _ in
                guard let self, let root = self.cachedRoot else { return }
                query.disableUpdates()
                var files: [ICloudFile] = []
                for case let item as NSMetadataItem in query.results {
                    guard let itemURL = item.value(forAttribute: NSMetadataItemURLKey) as? URL,
                          itemURL.path.hasPrefix(root.path + "/") else { continue }
                    let status = item.value(forAttribute: NSMetadataUbiquitousItemDownloadingStatusKey) as? String
                    files.append(ICloudFile(
                        path: String(itemURL.path.dropFirst(root.path.count + 1)),
                        size: (item.value(forAttribute: NSMetadataItemFSSizeKey) as? NSNumber)?.intValue,
                        modified: item.value(forAttribute: NSMetadataItemFSContentChangeDateKey) as? Date,
                        downloaded: status == NSMetadataUbiquitousItemDownloadingStatusCurrent
                    ))
                }
                query.enableUpdates()
                onChange(files.sorted { $0.path < $1.path })
            }
            let center = NotificationCenter.default
            self.observers = [
                center.addObserver(forName: .NSMetadataQueryDidFinishGathering, object: query, queue: .main, using: report),
                center.addObserver(forName: .NSMetadataQueryDidUpdate, object: query, queue: .main, using: report)
            ]
            self.query = query
            query.start()
        }
    }

    func stopWatching() {
        DispatchQueue.main.async { self.stopWatchingNow() }
    }

    private func stopWatchingNow() {
        query?.stop()
        query = nil
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers = []
    }
}

@objc(ICloudPlugin)
public class ICloudPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ICloudPlugin"
    public let jsName = "ICloud"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "list", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "download", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "fetch", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "put", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startWatching", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopWatching", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "paths", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "localGet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "localSet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "discard", returnType: CAPPluginReturnPromise)
    ]

    let folder = ICloudFolder()
    private let queue = DispatchQueue(label: "bass-hub.icloud", qos: .utility)

    /// Runs `work` off the main thread and settles the call with its result.
    private func run(_ call: CAPPluginCall, _ work: @escaping () throws -> [String: Any]) {
        queue.async {
            do { call.resolve(try work()) } catch { call.reject(error.localizedDescription) }
        }
    }

    private func path(_ call: CAPPluginCall) -> String? {
        guard let path = call.getString("path") else {
            call.reject("No path given.")
            return nil
        }
        return path
    }

    @objc func status(_ call: CAPPluginCall) {
        queue.async {
            do {
                let root = try self.folder.root()
                call.resolve(["available": true, "path": root.path])
            } catch {
                call.resolve(["available": false, "reason": error.localizedDescription])
            }
        }
    }

    @objc func list(_ call: CAPPluginCall) {
        let dir = call.getString("dir") ?? ""
        run(call) { ["files": try self.folder.list(dir).map { $0.json }] }
    }

    @objc func download(_ call: CAPPluginCall) {
        guard let path = path(call) else { return }
        run(call) { try self.folder.download(path); return [:] }
    }

    @objc func fetch(_ call: CAPPluginCall) {
        guard let path = path(call) else { return }
        run(call) { ["path": try self.folder.fetch(path)] }
    }

    @objc func put(_ call: CAPPluginCall) {
        guard let path = path(call), let source = call.getString("source") else {
            call.reject("No path or source given.")
            return
        }
        run(call) { try self.folder.put(path, from: source); return [:] }
    }

    @objc func remove(_ call: CAPPluginCall) {
        guard let path = path(call) else { return }
        run(call) { try self.folder.remove(path); return [:] }
    }

    /// Reports changes as `changed` events: `{ files: [...] }`.
    @objc func startWatching(_ call: CAPPluginCall) {
        queue.async {
            do { _ = try self.folder.root() } catch { call.reject(error.localizedDescription); return }
            self.folder.startWatching { files in
                self.notifyListeners("changed", data: ["files": files.map { $0.json }])
            }
            call.resolve()
        }
    }

    @objc func stopWatching(_ call: CAPPluginCall) {
        folder.stopWatching()
        call.resolve()
    }

    // MARK: Sync's local helpers (not iCloud)

    /// Where sync may make scratch files, and where backups live.
    @objc func paths(_ call: CAPPluginCall) {
        try? FileManager.default.createDirectory(at: DbPaths.backups, withIntermediateDirectories: true)
        let temp = FileManager.default.temporaryDirectory.appendingPathComponent("sync", isDirectory: true)
        try? FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
        call.resolve(["temp": temp.path, "backups": DbPaths.backups.path])
    }

    /// Small values kept outside the database (device id, on/off), so restoring
    /// a backup never copies them. Not in iCloud.
    @objc func localGet(_ call: CAPPluginCall) {
        guard let key = call.getString("key") else { call.reject("No key given."); return }
        let value = UserDefaults.standard.string(forKey: "sync.\(key)")
        call.resolve(["value": value.map { $0 as Any } ?? NSNull()])
    }

    @objc func localSet(_ call: CAPPluginCall) {
        guard let key = call.getString("key"), let value = call.getString("value") else {
            call.reject("No key or value given.")
            return
        }
        UserDefaults.standard.set(value, forKey: "sync.\(key)")
        call.resolve()
    }

    /// Deletes a scratch or fetched file, only inside the temporary directory.
    @objc func discard(_ call: CAPPluginCall) {
        guard let path = call.getString("path"),
              path.hasPrefix(FileManager.default.temporaryDirectory.path) || path.hasPrefix(NSTemporaryDirectory()) else {
            call.resolve()
            return
        }
        try? FileManager.default.removeItem(atPath: path)
        call.resolve()
    }
}
