// A short code typed into tiles, three and three as it is shown (components/PairDeviceDialog.tsx).
import { OTPField } from "@base-ui/react/otp-field";
import * as stylex from "@stylexjs/stylex";
import { type ClipboardEvent, type ReactNode, type Ref, useId } from "react";
import { colors, layout, radii, typography } from "@/theme/tokens.stylex";
import { codeDigits, SHORT_CODE_DIGITS } from "../../../../../src/shared/pairing-text.ts";
import { fieldStyles } from "./field.styles.ts";
import { sx } from "./sx.ts";

const places = Array.from({ length: SHORT_CODE_DIGITS }, (_, i) => i);
const secondHalf = SHORT_CODE_DIGITS / 2;

/** Full-width digits count as the digits they are; everything else goes. */
const onlyDigits = (text: string) => text.normalize("NFKC").replace(/\D/g, "");

export function CodeInput({
  code,
  onCode,
  onComplete,
  onOther,
  label,
  digitLabel,
  error,
  readOnly = false,
  ref,
}: {
  code: string;
  onCode: (code: string) => void;
  /** The last digit is in, or a whole code was pasted. */
  onComplete: (code: string) => void;
  /** Something typed or pasted that is no part of a code. */
  onOther: (text: string) => void;
  label: string;
  /** Names one tile for a screen reader; the first is named by `label`. */
  digitLabel: (place: number) => string;
  error?: ReactNode;
  readOnly?: boolean;
  /** The first tile. */
  ref?: Ref<HTMLInputElement>;
}) {
  const id = useId();
  const errorId = `${id}-error`;
  const invalid = Boolean(error);

  // A whole code takes the place of what is there, whichever tile has the focus: Base UI writes it from that tile on.
  const paste = (event: ClipboardEvent<HTMLInputElement>) => {
    if (readOnly) return;
    const text = event.clipboardData.getData("text/plain");
    const digits = codeDigits(text);
    if (digits !== undefined && digits.length < SHORT_CODE_DIGITS) return;
    event.preventDefault();
    if (digits === undefined) return onOther(text);
    onCode(digits);
    onComplete(digits);
  };

  return (
    <div {...stylex.props(fieldStyles.root, styles.field)}>
      <label htmlFor={id} {...stylex.props(fieldStyles.label)}>
        {label}
      </label>
      <OTPField.Root
        id={id}
        length={SHORT_CODE_DIGITS}
        value={code}
        onValueChange={onCode}
        onValueComplete={onComplete}
        onValueInvalid={(text) => codeDigits(text) === undefined && onOther(text)}
        validationType="none"
        normalizeValue={onlyDigits}
        inputMode="numeric"
        autoComplete="off"
        readOnly={readOnly}
        aria-describedby={invalid ? errorId : undefined}
        dir="ltr"
        className={sx(styles.tiles, invalid && styles.nudge)}
      >
        {places.map((i) => (
          <OTPField.Input
            key={i}
            ref={i === 0 ? ref : undefined}
            aria-label={i === 0 ? undefined : digitLabel(i + 1)}
            aria-invalid={invalid || undefined}
            onPaste={paste}
            className={sx(styles.tile, styles.input, i === secondHalf && styles.secondHalf, readOnly && styles.waiting, invalid && styles.invalid)}
          />
        ))}
      </OTPField.Root>
      {invalid && (
        <p id={errorId} role="alert" {...stylex.props(fieldStyles.message, fieldStyles.messageError)}>
          {error}
        </p>
      )}
    </div>
  );
}

const nudge = stylex.keyframes({ "30%": { transform: "translateX(-3px)" }, "65%": { transform: "translateX(2px)" } });

const styles = stylex.create({
  field: { gap: 8 },
  // Six squares of 48 and the gaps between them.
  tiles: { display: "flex", gap: 8, width: "100%", maxWidth: 340 },
  tile: {
    display: "grid",
    flex: 1,
    placeItems: "center",
    minWidth: 0,
    aspectRatio: "1",
    borderRadius: radii.md,
    fontFamily: typography.sans,
    fontSize: 20,
    lineHeight: "28px",
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
    color: colors.strong,
  },
  secondHalf: { marginInlineStart: 12 },
  input: {
    marginBlock: 0,
    marginInlineEnd: 0,
    padding: 0,
    borderWidth: 0,
    outline: "none",
    textAlign: "center",
    // A shade more than a tray: nothing but the fill shows an empty one.
    backgroundColor: { default: `color-mix(in srgb, ${colors.strong} 5.5%, transparent)`, ":focus": colors.card },
    boxShadow: { default: "none", ":focus": `inset 0 0 0 1.5px ${colors.strong}` },
    // The whole tile says that its digit is the one typed over.
    "::selection": { backgroundColor: "transparent" },
  },
  // While the code is tried: it stands, and nothing says it can be typed over.
  waiting: { color: colors.muted, boxShadow: "none" },
  // The tile to type in stays the one in ink.
  invalid: { boxShadow: { default: `inset 0 0 0 1px color-mix(in srgb, ${colors.warn} 55%, transparent)`, ":focus": `inset 0 0 0 1.5px ${colors.strong}` } },
  nudge: {
    animationName: { default: nudge, "@media (prefers-reduced-motion: reduce)": "none" },
    animationDuration: "320ms",
    animationTimingFunction: layout.ease,
  },
});
