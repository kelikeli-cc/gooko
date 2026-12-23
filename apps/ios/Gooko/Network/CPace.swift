import CryptoKit
import Foundation

/// CPace, the password-authenticated key exchange short pairing codes use (`PairingCode.swift`), as
/// draft-irtf-cfrg-cpace-21 defines it: suite CPACE-X25519-SHA512 with the key confirmation of its section 10.4. The
/// server's side is `src/cpace.ts`; both are held to the draft's vectors in `test/fixtures/cpace.json`. X25519,
/// SHA-512 and HMAC are CryptoKit's; only the map to the curve (`Field25519`) and the framing are written here.
struct CPace {
    enum Role { case initiator, responder }

    /// What both sides feed the exchange: the code, who talks to whom over which certificate, and a fresh random value.
    struct Input {
        let password: Data
        let channel: Data
        let sid: Data
    }

    struct Keys {
        let key: Data
        /// This side's proof that it has the key.
        let tag: Data
        fileprivate let theirs: Data
        fileprivate let macKey: SymmetricKey

        /// Whether the other side's proof is right.
        func verify(_ proof: Data) -> Bool {
            HMAC<SHA512>.isValidAuthenticationCode(proof, authenticating: theirs, using: macKey)
        }
    }

    enum Failure: Error { case invalidShare }

    let share: Data
    private let role: Role
    private let sid: Data
    private let scalar: Curve25519.KeyAgreement.PrivateKey

    init(_ role: Role, _ input: Input, scalar: Curve25519.KeyAgreement.PrivateKey = .init()) throws {
        self.role = role
        self.sid = input.sid
        self.scalar = scalar
        self.share = try Self.x25519(scalar, Self.generator(input))
    }

    /// The keys, from the other side's share. Throws on a share that forces a known result. `ad`: what the initiator
    /// and the responder each say of themselves, so neither one's proof can be played back to it.
    func finish(_ peer: Data, ad: (Data, Data) = (Data("initiator".utf8), Data("responder".utf8))) throws -> Keys {
        let secret = try Self.x25519(scalar, peer)
        let mine = role == .initiator
        let first = Self.lvCat(mine ? share : peer, ad.0)
        let second = Self.lvCat(mine ? peer : share, ad.1)
        let key = Self.sha512(Self.lvCat(Data("CPace255_ISK".utf8), sid, secret) + first + second)
        let macKey = SymmetricKey(data: Self.sha512(Data("CPaceMac".utf8) + sid + key))
        let tag = Data(HMAC<SHA512>.authenticationCode(for: mine ? first : second, using: macKey))
        return Keys(key: key, tag: tag, theirs: mine ? second : first, macKey: macKey)
    }

    /// `calculate_generator`: the base point only someone with the same input gets.
    static func generator(_ input: Input) -> Data {
        let dsi = Data("CPace255".utf8)
        let padding = max(0, SHA512.blockByteCount - withLength(input.password).count - withLength(dsi).count - 1)
        let hash = sha512(lvCat(dsi, input.password, Data(count: padding), input.channel, input.sid))
        return Field25519.elligator2(hash.prefix(32))
    }

    /// X25519; throws when the result is the neutral element, where CPace must abort.
    static func x25519(_ scalar: Curve25519.KeyAgreement.PrivateKey, _ point: Data) throws -> Data {
        guard let key = try? Curve25519.KeyAgreement.PublicKey(rawRepresentation: point),
            let shared = try? scalar.sharedSecretFromKeyAgreement(with: key)
        else { throw Failure.invalidShare }
        let secret = shared.withUnsafeBytes { Data($0) }
        guard secret.contains(where: { $0 != 0 }) else { throw Failure.invalidShare }
        return secret
    }

    /// `lv_cat`: each part with its length (LEB128) before it.
    static func lvCat(_ parts: Data...) -> Data {
        parts.reduce(into: Data()) { $0 += withLength($1) }
    }

    private static func withLength(_ data: Data) -> Data {
        var length = Data()
        var left = data.count
        repeat {
            length.append(UInt8(left & 0x7f) | (left > 0x7f ? 0x80 : 0))
            left >>= 7
        } while left > 0
        return length + data
    }

    private static func sha512(_ data: Data) -> Data { Data(SHA512.hash(data: data)) }
}

/// Arithmetic modulo 2^255 − 19, as far as the map to the curve needs it: four 64-bit limbs, the lowest first, below
/// 2^256 and only brought into range by `canonical`.
struct Field25519 {
    private var limbs: SIMD4<UInt64>

    init(_ small: UInt64) { limbs = [small, 0, 0, 0] }
    private init(limbs: SIMD4<UInt64>) { self.limbs = limbs }

    /// RFC 9380's Elligator 2 for Curve25519 (Z = 2), the u coordinate alone.
    static func elligator2(_ bytes: Data) -> Data {
        var r = Field25519(littleEndian: bytes)
        r.limbs[3] &= .max >> 1
        let (zero, one, a) = (Field25519(0), Field25519(1), Field25519(486_662))
        // v = −A / (1 + 2r²), or −v − A when v³ + Av² + v is no square.
        let v = zero.minus(a.times(one.plus(r.times(r).times(Field25519(2))).power(inverseExponent)))
        let curve = v.times(v).times(v.plus(a)).plus(v)
        let onCurve = curve.power(halfExponent).canonical.limbs == one.limbs
        return (onCurve ? v : zero.minus(v).minus(a)).littleEndian
    }

    /// p − 2: the inverse of a field element is that power of it.
    private static let inverseExponent: SIMD4<UInt64> = [.max - 20, .max, .max, .max >> 1]
    /// (p − 1) / 2: 1 for a square.
    private static let halfExponent: SIMD4<UInt64> = [.max - 9, .max, .max, .max >> 2]

    private init(littleEndian bytes: Data) {
        limbs = .zero
        for (index, byte) in bytes.prefix(32).enumerated() { limbs[index / 8] |= UInt64(byte) << (index % 8 * 8) }
    }

    private var littleEndian: Data {
        let value = canonical.limbs
        return Data((0..<32).map { UInt8(truncatingIfNeeded: value[$0 / 8] >> ($0 % 8 * 8)) })
    }

    private var canonical: Field25519 {
        var value = self
        // 2^255 is 19: bring the top bit down; the second time covers what the first carried up.
        for _ in 0..<2 {
            let top = value.limbs[3] >> 63
            value.limbs[3] &= .max >> 1
            value.limbs = Self.adding(value.limbs, top * 19).sum
        }
        // At p or above exactly when 19 more reaches 2^255.
        var less = Self.adding(value.limbs, 19).sum
        guard less[3] >> 63 == 1 else { return value }
        less[3] &= .max >> 1
        return Field25519(limbs: less)
    }

    private static func adding(_ limbs: SIMD4<UInt64>, _ small: UInt64) -> (sum: SIMD4<UInt64>, carry: UInt64) {
        var (sum, carry) = (limbs, small)
        for index in 0..<4 {
            let (partial, over) = sum[index].addingReportingOverflow(carry)
            (sum[index], carry) = (partial, over ? 1 : 0)
        }
        return (sum, carry)
    }

    /// `limbs` and `high` times 2^256, which is 38.
    private static func folded(_ limbs: SIMD4<UInt64>, _ high: UInt64) -> Field25519 {
        var (sum, carry) = (limbs, high)
        while carry > 0 { (sum, carry) = adding(sum, carry * 38) }
        return Field25519(limbs: sum)
    }

    private func plus(_ other: Field25519) -> Field25519 {
        var sum = SIMD4<UInt64>.zero
        var carry: UInt64 = 0
        for index in 0..<4 {
            let (partial, over) = limbs[index].addingReportingOverflow(other.limbs[index])
            let (whole, overAgain) = partial.addingReportingOverflow(carry)
            (sum[index], carry) = (whole, over || overAgain ? 1 : 0)
        }
        return Self.folded(sum, carry)
    }

    private func minus(_ other: Field25519) -> Field25519 {
        // Adds p's multiple 2^256 − 38 less the other, in range once that is canonical.
        let whole: SIMD4<UInt64> = [.max - 37, .max, .max, .max]
        var negative = SIMD4<UInt64>.zero
        var borrow: UInt64 = 0
        let taken = other.canonical.limbs
        for index in 0..<4 {
            let (partial, under) = whole[index].subtractingReportingOverflow(taken[index])
            let (left, underAgain) = partial.subtractingReportingOverflow(borrow)
            (negative[index], borrow) = (left, under || underAgain ? 1 : 0)
        }
        return plus(Field25519(limbs: negative))
    }

    private func times(_ other: Field25519) -> Field25519 {
        var product = [UInt64](repeating: 0, count: 8)
        for i in 0..<4 {
            product[i + 4] = Self.add(limbs[i], times: other.limbs, to: &product, at: i)
        }
        var low = Array(product[0..<4])
        let carry = Self.add(38, times: [product[4], product[5], product[6], product[7]], to: &low, at: 0)
        return Self.folded([low[0], low[1], low[2], low[3]], carry)
    }

    /// Adds `factor * limbs` into `sum` from `start` on and gives back what goes over its four limbs.
    private static func add(
        _ factor: UInt64, times limbs: SIMD4<UInt64>, to sum: inout [UInt64], at start: Int
    ) -> UInt64 {
        var carry: UInt64 = 0
        for index in 0..<4 {
            let (high, low) = factor.multipliedFullWidth(by: limbs[index])
            let (partial, over) = sum[start + index].addingReportingOverflow(low)
            let (whole, overAgain) = partial.addingReportingOverflow(carry)
            sum[start + index] = whole
            carry = high + (over ? 1 : 0) + (overAgain ? 1 : 0)
        }
        return carry
    }

    private func power(_ exponent: SIMD4<UInt64>) -> Field25519 {
        var result = Field25519(1)
        for bit in (0..<256).reversed() {
            result = result.times(result)
            if exponent[bit / 64] >> (bit % 64) & 1 == 1 { result = result.times(self) }
        }
        return result
    }
}
