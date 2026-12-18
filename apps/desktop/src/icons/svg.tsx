// The 24-unit outlined frame every icon in this folder draws into. The strokes are drawn as a mask over one fill of
// the text color, so where two strokes overlap a translucent color does not darken.
import { type CSSProperties, type ReactNode, useId } from "react";

export function Svg({
  size = 24,
  className,
  style,
  children,
}: {
  size?: number | string;
  className?: string;
  ariaHidden?: boolean;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const id = useId();
  const px = typeof size === "number" ? `${size}px` : size;
  return (
    <svg width={px} height={px} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" className={className} style={style} aria-hidden="true">
      <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
        <rect width="24" height="24" fill="#000" />
        <g fill="none" style={{ color: "#fff" }}>
          {children}
        </g>
      </mask>
      <rect width="24" height="24" fill="currentColor" mask={`url(#${id})`} />
    </svg>
  );
}
