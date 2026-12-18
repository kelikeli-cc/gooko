// Leading `+` action button for Composer: picks files to attach.

import * as stylex from "@stylexjs/stylex";
import { useRef } from "react";
import { IconButton } from "@/components/ui/IconButton";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconPlusLarge } from "@/icons/central";
import { useT } from "../i18n.ts";

export function ComposerAttachTrigger({ disabled, onFiles }: { readonly disabled?: boolean; readonly onFiles: (files: FileList) => void }) {
  const t = useT();
  const fileInput = useRef<HTMLInputElement>(null);

  return (
    <>
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files?.length) onFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <Tooltip content={t("composer.attach")} side="top">
        <IconButton
          icon={IconPlusLarge}
          size="sm"
          iconSize={16}
          xstyle={styles.attach}
          label={t("composer.attach")}
          title=""
          disabled={disabled}
          onClick={() => fileInput.current?.click()}
        />
      </Tooltip>
    </>
  );
}

const styles = stylex.create({
  // As tall as the round model picker and send buttons beside it.
  attach: { width: 30, height: 30, borderRadius: 999 },
});
