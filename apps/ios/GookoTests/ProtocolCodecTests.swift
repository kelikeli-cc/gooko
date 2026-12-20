import Foundation
import Testing
@testable import Gooko

@Suite("ProtocolCodec")
struct ProtocolCodecTests {
    @Test("Encodes hello message with ios platform")
    func encodesHello() throws {
        let data = try JSONEncoder().encode(ClientMessage.hello(token: "tok_123", platform: .ios))
        let dict = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(dict["t"] as? String == "hello")
        #expect(dict["token"] as? String == "tok_123")
        #expect(dict["platform"] as? String == "ios")
        #expect(["en", "zh-Hans"].contains(dict["language"] as? String ?? ""))
    }

    @Test("Says its protocol version in hello: the server sends conversations only to an app in its window")
    func helloCarriesProtocol() throws {
        let data = try JSONEncoder().encode(ClientMessage.hello(token: "tok_123", platform: .ios))
        let dict = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(dict["protocol"] as? Int == AppIdentity.protocolVersion)
    }

    @Test("Says its time zone in hello: quiet hours follow the person's clock, not the host's")
    func helloCarriesTimeZone() throws {
        let data = try JSONEncoder().encode(ClientMessage.hello(token: "tok_123", platform: .ios))
        let dict = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(dict["timeZone"] as? String == TimeZone.current.identifier)
    }

    @Test("Decodes welcome message with self, host, and conversations")
    func decodesWelcome() throws {
        let json = """
            {
              "t": "welcome",
              "conversations": [
                {
                  "id": "main",
                  "kind": "main",
                  "title": "Gooko",
                  "cwd": "/tmp",
                  "origin": "owner",
                  "setup": "ready",
                  "running": false,
                  "createdAt": 1700000000000,
                  "extraDirs": [],
                  "unread": true,
                  "updatedAt": 1700000001000,
                  "preview": "你好"
                }
              ],
              "projects": [],
              "assistants": [],
              "host": {
                "name": "home-host",
                "platform": "darwin",
                "lanAddresses": ["192.168.1.20"],
                "publicUrls": ["wss://100.64.0.9:4801"]
              },
              "self": {
                "deviceId": "dev-1",
                "deviceName": "iPhone",
                "isLocal": false,
                "platform": "ios"
              },
              "onlineDevices": []
            }
            """

        let msg = try JSONDecoder().decode(ServerMessage.self, from: Data(json.utf8))
        guard case .welcome(let payload) = msg else {
            Issue.record("Expected welcome payload")
            return
        }
        #expect(payload.conversations.count == 1)
        #expect(payload.conversations[0].id == "main")
        #expect(payload.host?.publicUrls == ["wss://100.64.0.9:4801"])
        #expect(payload.selfInfo?.platform == .ios)
    }

    @Test("Forward-compatibly decodes unknown server message types")
    func decodesUnknownMessageType() throws {
        let json = #"{"t":"future_feature","data":42}"#
        let msg = try JSONDecoder().decode(ServerMessage.self, from: Data(json.utf8))
        #expect(msg == .unknown(type: "future_feature"))
    }
}
