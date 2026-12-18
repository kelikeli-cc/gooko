#!/bin/bash
# Creates a persistent 10-year self-signed Code Signing certificate ("Gooko Local Signing") in the user's login
# keychain so macOS TCC and Local Network permissions survive rebuilds of Gooko.app (no Apple Developer account
# required). Public releases override this with GOOKO_SIGN_IDENTITY="Developer ID Application: ...".
set -euo pipefail

CERT_NAME="${GOOKO_LOCAL_CERT_NAME:-Gooko Local Signing}"
KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"

find_hash() {
  security find-identity -p codesigning "$KEYCHAIN" 2>/dev/null \
    | awk -v name="\"$CERT_NAME\"" 'index($0, name) { print $2; exit }'
}

EXISTING="$(find_hash || true)"
if [ -n "$EXISTING" ]; then
  echo "already exists: $CERT_NAME ($EXISTING)"
  exit 0
fi

TMP="$(mktemp -d)"
cleanup() { rm -rf "$TMP"; }
trap cleanup EXIT
umask 077

PASS="$(openssl rand -hex 16)"

cat > "$TMP/openssl.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = v3_codesign
prompt = no

[dn]
CN = $CERT_NAME

[v3_codesign]
basicConstraints = critical, CA:FALSE
keyUsage = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
subjectKeyIdentifier = hash
EOF

openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout "$TMP/key.pem" \
  -out "$TMP/cert.pem" \
  -days 3650 \
  -config "$TMP/openssl.cnf" 2>/dev/null

# Use legacy PKCS#12 encryption flags when running under OpenSSL 3 so macOS security(1) accepts the bundle.
if openssl pkcs12 -help 2>&1 | grep -q -- "-legacy"; then
  openssl pkcs12 -export -legacy \
    -inkey "$TMP/key.pem" \
    -in "$TMP/cert.pem" \
    -out "$TMP/cert.p12" \
    -passout "pass:$PASS"
else
  openssl pkcs12 -export \
    -inkey "$TMP/key.pem" \
    -in "$TMP/cert.pem" \
    -out "$TMP/cert.p12" \
    -passout "pass:$PASS"
fi

# -T /usr/bin/codesign lets codesign run headlessly (e.g. over SSH) without a Keychain GUI prompt.
security import "$TMP/cert.p12" \
  -k "$KEYCHAIN" \
  -P "$PASS" \
  -T /usr/bin/codesign \
  -T /usr/bin/security >/dev/null

HASH="$(find_hash || true)"
if [ -z "$HASH" ]; then
  echo "error: imported certificate not visible in $KEYCHAIN" >&2
  exit 1
fi
echo "created: $CERT_NAME ($HASH)"
