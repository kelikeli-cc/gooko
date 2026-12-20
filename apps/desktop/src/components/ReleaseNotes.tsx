// A desktop release's notes (the subset releaseNotesText.ts reads): `###` groups as <h4> (a settings card's section
// title is the <h3>), paragraphs, lists, bold and code. Text only: nothing in the notes becomes markup of its own.
// The sidebar's one line is plainReleaseSummary (releaseNotesText.ts).

import * as stylex from "@stylexjs/stylex";
import { Fragment } from "react";
import { colors, radii, typography } from "@/theme/tokens.stylex";
import type { ReleaseBlock, ReleaseInline } from "../releaseNotesText.ts";

const styles = stylex.create({
  root: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    fontSize: "12.5px",
    lineHeight: "19px",
    color: colors.text,
    overflowWrap: "anywhere",
  },
  heading: {
    margin: 0,
    marginTop: "4px",
    fontSize: "12.5px",
    fontWeight: 600,
    color: colors.strong,
  },
  first: {
    marginTop: 0,
  },
  paragraph: {
    margin: 0,
  },
  list: {
    margin: 0,
    paddingInlineStart: "18px",
    display: "flex",
    flexDirection: "column",
    gap: "3px",
  },
  strong: {
    fontWeight: 600,
    color: colors.strong,
  },
  code: {
    fontFamily: typography.mono,
    fontSize: "0.92em",
    paddingInline: "4px",
    paddingBlock: "1px",
    borderRadius: radii.xs,
    backgroundColor: colors.chip,
    // CJK–Latin spacing is for prose: a command is spaced as typed.
    textAutospace: "no-autospace",
  },
});

function Inline({ parts }: { parts: ReleaseInline[] }) {
  return (
    <>
      {parts.map((part, i) =>
        part.kind === "strong" ? (
          <strong key={i} {...stylex.props(styles.strong)}>
            {part.text}
          </strong>
        ) : part.kind === "code" ? (
          <code key={i} {...stylex.props(styles.code)}>
            {part.text}
          </code>
        ) : (
          <Fragment key={i}>{part.text}</Fragment>
        ),
      )}
    </>
  );
}

export function ReleaseNotesView({ blocks, id }: { blocks: ReleaseBlock[]; id?: string }) {
  return (
    <div id={id} {...stylex.props(styles.root)}>
      {blocks.map((block, i) =>
        block.kind === "heading" ? (
          <h4 key={i} {...stylex.props(styles.heading, i === 0 && styles.first)}>
            <Inline parts={block.inline} />
          </h4>
        ) : block.kind === "paragraph" ? (
          <p key={i} {...stylex.props(styles.paragraph)}>
            <Inline parts={block.inline} />
          </p>
        ) : (
          <ul key={i} {...stylex.props(styles.list)}>
            {block.items.map((item, j) => (
              <li key={j}>
                <Inline parts={item} />
              </li>
            ))}
          </ul>
        ),
      )}
    </div>
  );
}
