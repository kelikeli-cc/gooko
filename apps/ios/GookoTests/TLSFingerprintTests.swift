import Foundation
import Security
import Testing
@testable import Gooko

@Suite("TLSFingerprint")
struct TLSFingerprintTests {
    /// Real EC P-256 self-signed X.509 certificate DER generated alongside Node's `X509Certificate.fingerprint256`.
    private static let testCertDERBase64 =
        "MIIBXjCCAQSgAwIBAgIUEXC+EezfpWz9laNawe81g3HrRaAwCgYIKoZIzj0EAwIwFTETMBEGA1UEAwwKZ29va28tdGVzdDAeFw0yNjExMjcwMjAyMjlaFw0yNjExMjgwMjAyMjlaMBUxEzARBgNVBAMMCmdvb2tvLXRlc3QwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAQRTl2J+94I0GYXw87Ankd3XEhWcaA7TRYp4EjDUSHOXB+PVJKw6Mg8AvJ7nmX0dc2Efr6Qy39p7nulpmVnVeAVozIwMDAdBgNVHQ4EFgQU652PucHHwKFXPPWLh4HS1x41bfcwDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNIADBFAiAdCh+XpgTZaCWDmZUCejaMob6+5EZeskuD6CUEODAexgIhAIEcex3T8/9lOk5PSOEbaGTnAPY7ADtGWMuLZPtcUSB/"

    private static let expectedNodeFingerprint256 =
        "E8:30:CD:D9:9A:91:2F:1B:CD:BE:E4:CF:3B:EB:53:05:08:F2:3D:DE:B5:CF:2B:8D:C6:4D:16:C9:D6:05:3A:20"

    @Test("Matches Node X509Certificate.fingerprint256 byte-for-byte via SecCertificateCopyData")
    func matchesNodeFingerprint256() throws {
        let derData = try #require(Data(base64Encoded: Self.testCertDERBase64))
        let secCert = try #require(SecCertificateCreateWithData(nil, derData as CFData))
        let copiedDER = SecCertificateCopyData(secCert) as Data
        let computed = TLSFingerprint.sha256ColonHex(for: copiedDER)

        #expect(computed == Self.expectedNodeFingerprint256)
        #expect(TLSFingerprint.constantTimeEquals(computed, Self.expectedNodeFingerprint256))
    }

    @Test("Constant-time comparison rejects subtle mismatches")
    func constantTimeEqualsRejectsMismatches() {
        #expect(TLSFingerprint.constantTimeEquals("AA:BB:CC", "AA:BB:CC"))
        #expect(!TLSFingerprint.constantTimeEquals("AA:BB:CC", "AA:BB:CD"))
        #expect(!TLSFingerprint.constantTimeEquals("AA:BB:CC", "AA:BB"))
    }

    @Test("Short display truncates long SHA-256 fingerprints cleanly")
    func formatsShortDisplay() {
        #expect(TLSFingerprint.shortDisplay(Self.expectedNodeFingerprint256) == "E8:30:CD:D9 … 3A:20")
    }

    @Test("Binary upload request sends conversation and percent-encoded filename via X-Gooko headers")
    func buildUploadRequestUsesExpectedHeaders() throws {
        let target = HTTPSMediaTarget(
            baseURL: try #require(URL(string: "https://192.168.1.3:4801")),
            fingerprint: Self.expectedNodeFingerprint256,
            token: "tok_secret_123"
        )
        let req = try PinnedHTTPSClient.buildUploadRequest(
            target: target,
            conversation: "main",
            name: "照片 photo 1.jpg",
            mimeType: "image/jpeg"
        )
        #expect(req.httpMethod == "POST")
        #expect(req.url?.path == "/v1/files")
        #expect(req.url?.query == nil)
        #expect(req.value(forHTTPHeaderField: "Authorization") == "Bearer tok_secret_123")
        #expect(req.value(forHTTPHeaderField: "Content-Type") == "image/jpeg")
        #expect(req.value(forHTTPHeaderField: "X-Gooko-Conversation") == "main")
        let encodedName = try #require(req.value(forHTTPHeaderField: "X-Gooko-Filename"))
        #expect(encodedName.removingPercentEncoding == "照片 photo 1.jpg")
    }
}
