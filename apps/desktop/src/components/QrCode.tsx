// Crisp, zero-canvas SVG QR code powered by `uqr` (fixed high-contrast light surface for reliable mobile scanning).
import * as stylex from "@stylexjs/stylex";
import { useMemo } from "react";
import { encode } from "uqr";
import { colors, radii } from "@/theme/tokens.stylex";

export function QrCode({ value, size = 188, label, expired = false }: { value: string; size?: number; label: string; expired?: boolean }) {
  const encoded = useMemo(() => {
    try {
      // Shown on a screen, nothing wears it off: the least correction makes the largest modules, and the standard asks for
      // four of them empty around.
      const qr = encode(value, { ecc: "L", border: 4 });
      const parts: string[] = [];
      for (let y = 0; y < qr.size; y++) {
        const row = qr.data[y]!;
        for (let x = 0; x < qr.size; x++) {
          if (row[x]) parts.push(`M${x},${y}h1v1h-1z`);
        }
      }
      return { viewBox: `0 0 ${qr.size} ${qr.size}`, path: parts.join("") };
    } catch {
      return undefined;
    }
  }, [value]);

  if (!encoded) return null;

  return (
    <div {...stylex.props(styles.qrFrame, styles.qrSize(size), expired && styles.qrFrameExpired)}>
      <svg viewBox={encoded.viewBox} width={size} height={size} role="img" aria-label={label} shapeRendering="crispEdges">
        <rect width="100%" height="100%" {...stylex.props(styles.qrPaper)} />
        <path d={encoded.path} {...stylex.props(styles.qrInk)} />
      </svg>
    </div>
  );
}

const styles = stylex.create({
  qrFrame: {
    display: "grid",
    placeItems: "center",
    borderRadius: radii.md,
    overflow: "hidden",
    backgroundColor: colors.qrPaper,
    boxShadow: `0 0 0 0.5px ${colors.lineStrong}`,
  },
  qrSize: (size: number) => ({
    width: size,
    height: size,
  }),
  qrFrameExpired: {
    opacity: 0.2,
  },
  qrPaper: {
    fill: colors.qrPaper,
  },
  qrInk: {
    fill: colors.qrInk,
  },
});
