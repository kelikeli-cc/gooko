// The app's icons: Central Icons (iconists), one style, only the ones in use, embedded in icons/central.tsx under the
// owner's license (not this project's: see NOTICE). How thick their lines are drawn: icons/svg.tsx.
import type { ComponentType } from "react";

export type IconComponent = ComponentType<{ size?: number; solid?: boolean; className?: string }>;

/** The size goes with the text beside the icon (docs/design-system.md §4); 12 is for a chevron, a tick or a cross. */
export type IconSize = 12 | 14 | 16 | 18 | 20;

/** An icon beside text or in a button. Its line is as thick as the strokes of the text beside it (`icons/svg.tsx`); `solid` is for the page one is on. */
export const Icon = ({ icon: Glyph, size = 16, solid, className }: { icon: IconComponent; size?: IconSize; solid?: boolean; className?: string }) => (
  <Glyph size={size} solid={solid} className={className} />
);

/** A solid bolt: a mark this small (a worktree ready to go) reads better solid. */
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
