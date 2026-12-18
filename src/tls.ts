// The server's TLS identity: a self-signed certificate made once with the system openssl. Clients do not check the
// host name (the host Mac is reached by LAN IP, .local name or a private-network address); they pin the certificate's
// SHA-256 fingerprint, which they get from the pairing link (docs/architecture.md, "Client protocol").
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface TlsIdentity {
  readonly key: string;
  readonly cert: string;
  /** SHA-256 fingerprint, upper-case hex pairs separated by colons (Node's `fingerprint256`). */
  readonly fingerprint: string;
}

export function ensureTlsIdentity(dir: string): TlsIdentity {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const keyPath = join(dir, "key.pem");
  const certPath = join(dir, "cert.pem");
  if (!existsSync(keyPath) || !existsSync(certPath)) {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-days",
        "3650",
        "-subj",
        "/CN=Gooko",
        "-keyout",
        keyPath,
        "-out",
        certPath,
      ],
      { stdio: "ignore" },
    );
    chmodSync(keyPath, 0o600);
  }
  const cert = readFileSync(certPath, "utf8");
  return { key: readFileSync(keyPath, "utf8"), cert, fingerprint: new X509Certificate(cert).fingerprint256 };
}
