// The 24-unit outlined frame every icon in this folder draws into. The strokes are drawn as a mask over one fill of
// the text color, so where two strokes overlap a translucent color does not darken.
// The width of the line is not in the icons but here (docs/design-system.md §4). In the 24 units of the frame it is 1.5,
// which at 16 px is the 1 px that regular text beside it is drawn with; 2 at 12 px, where 1.5 would be thinner than any
// text; and what `--icon-stroke` says in a control whose label is medium.
import { type CSSProperties, type ReactNode, useId } from "react";

export function Svg({
  size = 24,
  className,
  style,
  small,
  solid,
  filled,
  children,
}: {
  size?: number | string;
  className?: string;
  ariaHidden?: boolean;
  style?: CSSProperties;
  /** The drawing for 12 px: its lines for stroke 2 fall on whole pixels there, those of `children` do not. */
  small?: ReactNode;
  /** Draws `filled` where the icon has it: the current item of a navigation. */
  solid?: boolean;
  filled?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const tiny = typeof size === "number" && size <= 12;
  const px = typeof size === "number" ? `${size}px` : size;
  return (
    <svg
      width={px}
      height={px}
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      style={{ flexShrink: 0, stroke: "none", ...style }}
      aria-hidden="true"
    >
      <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
        <rect width="24" height="24" fill="#000" />
        <g fill="none" style={{ color: "#fff", strokeWidth: tiny ? 2 : "var(--icon-stroke, 1.5)" }}>
          {(solid && filled) || (tiny && small) || children}
        </g>
      </mask>
      <rect width="24" height="24" fill="currentColor" mask={`url(#${id})`} />
    </svg>
  );
}
