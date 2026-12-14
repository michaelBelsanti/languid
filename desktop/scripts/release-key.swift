// Run on the release Mac only. Nothing secret crosses stdout, argv or the environment.
// `init` creates a new key once. Neither signing nor a failed lookup ever creates a replacement.
import CryptoKit
import Foundation
import Security
import LocalAuthentication

func stop(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}
let item: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "ai.languid.desktop.release",
    kSecAttrAccount as String: "ed25519-v1",
    kSecAttrSynchronizable as String: false,
]
let operation = CommandLine.arguments.dropFirst().first
if operation == "init" {
    let key = Curve25519.Signing.PrivateKey()
    var add = item
    add[kSecValueData as String] = key.rawRepresentation
    add[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    let status = SecItemAdd(add as CFDictionary, nil)
    guard status == errSecSuccess else { stop("Key not created (Keychain \(status)). Never replace an existing key.") }
    print(key.publicKey.rawRepresentation.base64EncodedString())
} else if operation == "public" || operation == "sign" {
    var query = item
    query[kSecReturnData as String] = true
    let context = LAContext()
    context.interactionNotAllowed = true
    query[kSecUseAuthenticationContext as String] = context
    var result: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    guard status == errSecSuccess, let data = result as? Data,
          let key = try? Curve25519.Signing.PrivateKey(rawRepresentation: data) else {
        stop("Release key unavailable (Keychain \(status)). Run on the original signing Mac.")
    }
    if operation == "public" {
        print(key.publicKey.rawRepresentation.base64EncodedString())
    } else {
        let input = FileHandle.standardInput.readDataToEndOfFile()
        guard input.count <= 2048, input.starts(with: Data("languid-desktop-release-v1\n".utf8)),
              let signature = try? key.signature(for: input) else { stop("Invalid release message") }
        print(signature.base64EncodedString())
    }
} else {
    stop("Usage: swift desktop/scripts/release-key.swift init|public|sign")
}
