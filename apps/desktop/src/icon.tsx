// The app's icons: Central Icons (iconists), one style, only the ones in use, embedded in icons/central.tsx under the
// owner's license (not this project's: see NOTICE). Stroke and corner come with the style.
import type { ComponentType, CSSProperties } from "react";

export type IconComponent = ComponentType<{ size?: number | string; className?: string; ariaHidden?: boolean; style?: CSSProperties }>;

// Central draws inside more padding than the set it replaced: one pixel more keeps icons as present at the same size.
export const Icon = ({ icon: Glyph, size = 16, className }: { icon: IconComponent; size?: number; className?: string }) => (
  <Glyph size={size + 1} className={className} ariaHidden />
);

/**
 * The same icons at the size their own box asks for ("100%" when CSS sizes it). `stroke: none` on the svg keeps a
 * parent's stroke styling off these.
 */
export const UiIcon = ({ icon: Glyph, size = "100%", className }: { icon: IconComponent; size?: number | string; className?: string }) => (
  <Glyph size={size} className={className} ariaHidden style={{ stroke: "none" }} />
);

/**
 * A solid bolt: the outlined style has no filled glyphs, and a mark this small (a worktree ready to go) reads better
 * solid. Drawn to the same 24-unit box as the others.
 */
export const IconBoltFill: IconComponent = ({ size = 24, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" className={className} aria-hidden="true" fill="currentColor">
    <path d="M13.5 2.5 4.5 14h7l-1 7.5 9-11.5h-7z" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" />
  </svg>
);

/** A solid stop square: on the filled send button, where the outlined square reads as a checkbox. */
export const IconStopFill: IconComponent = ({ size = 24, className }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" className={className} aria-hidden="true" fill="currentColor">
    <rect x="5" y="5" width="14" height="14" rx="3" />
  </svg>
);
