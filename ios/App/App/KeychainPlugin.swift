import Capacitor
import Foundation
import Security

/// AI API keys, in this iPad's Keychain. Never in the database, so snapshots
/// don't carry them, and kept on this device only: not synced through iCloud
/// and not restored to a different device from a backup.
@objc(KeychainPlugin)
public class KeychainPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "KeychainPlugin"
    public let jsName = "Keychain"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "get", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise)
    ]

    private let service = "Bass Hub AI keys"

    private func query(_ account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
    }

    private func account(_ call: CAPPluginCall) -> String? {
        guard let account = call.getString("account"), !account.isEmpty else {
            call.reject("No account given.")
            return nil
        }
        return account
    }

    private func failure(_ status: OSStatus) -> String {
        let text = SecCopyErrorMessageString(status, nil) as String? ?? "error \(status)"
        return "The Keychain refused: \(text)"
    }

    @objc func get(_ call: CAPPluginCall) {
        guard let account = account(call) else { return }
        var request = query(account)
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &item)
        if status == errSecItemNotFound {
            call.resolve(["value": NSNull()])
        } else if status == errSecSuccess, let data = item as? Data, let value = String(data: data, encoding: .utf8) {
            call.resolve(["value": value])
        } else {
            call.reject(failure(status))
        }
    }

    @objc func set(_ call: CAPPluginCall) {
        guard let account = account(call) else { return }
        guard let value = call.getString("value"), let data = value.data(using: .utf8) else {
            call.reject("No key given.")
            return
        }
        SecItemDelete(query(account) as CFDictionary)
        var item = query(account)
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let status = SecItemAdd(item as CFDictionary, nil)
        if status == errSecSuccess {
            call.resolve()
        } else {
            call.reject(failure(status))
        }
    }

    @objc func remove(_ call: CAPPluginCall) {
        guard let account = account(call) else { return }
        let status = SecItemDelete(query(account) as CFDictionary)
        if status == errSecSuccess || status == errSecItemNotFound {
            call.resolve()
        } else {
            call.reject(failure(status))
        }
    }
}
