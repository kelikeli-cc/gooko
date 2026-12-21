// Pure helper for PairDeviceDialog: detects a genuinely new paired device for the owner without false positives
// from already-known devices reconnecting or owner-scoped presence during member invites.

export function findNewlyPairedDeviceId(
  knownDeviceIds: readonly string[] | undefined,
  onlineDevices: readonly { readonly deviceId: string }[],
  isMemberInvite: boolean,
): string | undefined {
  if (isMemberInvite || !knownDeviceIds) return undefined;
  const known = new Set(knownDeviceIds);
  for (const device of onlineDevices) {
    if (device.deviceId && !known.has(device.deviceId)) return device.deviceId;
  }
  return undefined;
}
