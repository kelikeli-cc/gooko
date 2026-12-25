// The arrows at the sides of the image viewer.
import * as stylex from "@stylexjs/stylex";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconChevronLeftMedium, IconChevronRightMedium } from "@/icons/central";
import { useT } from "../i18n.ts";
import { Icon } from "../icon.tsx";
import { lightboxStyles as styles } from "./ImageLightbox.styles.ts";

export function ImageLightboxNav({ canPrev, canNext, onStep }: { canPrev: boolean; canNext: boolean; onStep: (delta: -1 | 1) => void }) {
  const t = useT();
  return (
    <>
      <Tooltip content={t("media.prevImage")} shortcut="←" side="right" disabled={!canPrev}>
        <button type="button" {...stylex.props(styles.navBtn, styles.navPrev)} disabled={!canPrev} aria-label={t("media.prevImage")} onClick={() => onStep(-1)}>
          <Icon icon={IconChevronLeftMedium} size={20} />
        </button>
      </Tooltip>
      <Tooltip content={t("media.nextImage")} shortcut="→" side="left" disabled={!canNext}>
        <button type="button" {...stylex.props(styles.navBtn, styles.navNext)} disabled={!canNext} aria-label={t("media.nextImage")} onClick={() => onStep(1)}>
          <Icon icon={IconChevronRightMedium} size={20} />
        </button>
      </Tooltip>
    </>
  );
}
