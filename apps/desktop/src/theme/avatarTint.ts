// The soft colors behind initials (an avatar without a picture, an @mention without one): a hue picked from a stable
// key, at one lightness and chroma per theme. OKLCH keeps the lightness even across hues, so every pair reads the
// same (letters at least 5.3:1 on their tint in light, 7.6:1 in dark). Kept in theme/ because it writes colors.

/** The eight hues, in OKLCH degrees: blue, green, amber, orange, pink, violet, teal, sky. */
const HUES = [257, 156, 79, 47, 357, 298, 184, 229];

/** One of eight hues, the same for the same key. */
export function hueOf(key: string): number {
  let h = 7;
  for (const c of key) h = (h * 31 + (c.codePointAt(0) ?? 0)) >>> 0;
  return HUES[h % HUES.length];
}

/** Background and text color for initials on the key's hue, for both themes (`light-dark()` follows color-scheme). */
export function avatarTint(key: string): { backgroundColor: string; color: string } {
  const hue = hueOf(key);
  return {
    backgroundColor: `light-dark(oklch(0.945 0.028 ${hue}), oklch(0.34 0.04 ${hue}))`,
    color: `light-dark(oklch(0.48 0.085 ${hue}), oklch(0.86 0.07 ${hue}))`,
  };
}
