// Mechanical display cleanup for host and device names: removes unambiguous local DNS suffixes
// (`.local`, `.lan`, etc.), without guessing or rewriting the user's chosen name.

const DNS_SUFFIX_RE = /\.(?:local|lan|home\.arpa|home|localdomain|internal)$/i;

export function friendlyDeviceName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const cleaned = trimmed.replace(DNS_SUFFIX_RE, "").trim();
  return cleaned || trimmed;
}
