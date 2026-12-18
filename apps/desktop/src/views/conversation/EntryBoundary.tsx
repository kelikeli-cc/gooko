// One item of the conversation: the room above it (rhythm.ts), and a fallback if it fails to render, so one broken
// entry never takes the whole conversation down.
import * as stylex from "@stylexjs/stylex";
import { PureComponent, type ReactNode } from "react";

/** The room above an item, as its own element: items stay direct children of the list, aligned as they are. */
export function Gap({ px }: { px: number }) {
  return px > 0 ? <div {...stylex.props(styles.gap(px))} aria-hidden="true" /> : null;
}

export class EntryBoundary extends PureComponent<{ fallback: ReactNode; children: ReactNode; gap?: number }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    return (
      <>
        <Gap px={this.props.gap ?? 0} />
        {this.state.failed ? this.props.fallback : this.props.children}
      </>
    );
  }
}

const styles = stylex.create({
  gap: (px: number) => ({
    flexShrink: 0,
    height: px,
  }),
});
