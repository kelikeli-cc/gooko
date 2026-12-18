// Cuts a square out of a picture the person chose for an avatar: drag (or the arrow keys) to move it, the slider to
// zoom. The picture is read upright (`createImageBitmap` follows its EXIF orientation) and given back as a square PNG
// of at most 512 px, which the server keeps as it is (src/avatar-store.ts).
import * as stylex from "@stylexjs/stylex";
import { type KeyboardEvent, type PointerEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Slider } from "@/components/ui/Slider";
import { colors } from "@/theme/tokens.stylex";
import { useT } from "../i18n.ts";

const VIEW = 208;
const OUT_MAX = 512;
const MAX_ZOOM = 3;

interface Offset {
  readonly x: number;
  readonly y: number;
}

export function AvatarCropper({ file, onCancel, onDone }: { file: File; onCancel: () => void; onDone: (png: File) => void }) {
  const t = useT();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{ readonly id: number; readonly x: number; readonly y: number; readonly from: Offset } | null>(null);
  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState<Offset>({ x: 0, y: 0 });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    let made: ImageBitmap | undefined;
    setBitmap(null);
    setFailed(false);
    setZoom(1);
    setOffset({ x: 0, y: 0 });
    createImageBitmap(file).then(
      (next) => {
        made = next;
        if (live) setBitmap(next);
        else next.close();
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
      made?.close();
    };
  }, [file]);

  // The picture covers the square at zoom 1; `offset` moves its middle, never so far that an edge shows.
  const scale = bitmap ? (VIEW / Math.min(bitmap.width, bitmap.height)) * zoom : 1;
  const clamp = (next: Offset, z = zoom): Offset => {
    if (!bitmap) return next;
    const s = (VIEW / Math.min(bitmap.width, bitmap.height)) * z;
    const maxX = Math.max(0, (bitmap.width * s - VIEW) / 2);
    const maxY = Math.max(0, (bitmap.height * s - VIEW) / 2);
    return { x: Math.min(maxX, Math.max(-maxX, next.x)), y: Math.min(maxY, Math.max(-maxY, next.y)) };
  };

  const draw = (canvas: HTMLCanvasElement, side: number) => {
    const ctx = canvas.getContext("2d");
    if (!ctx || !bitmap) return;
    const k = side / VIEW;
    const w = bitmap.width * scale * k;
    const h = bitmap.height * scale * k;
    ctx.imageSmoothingQuality = "high";
    ctx.clearRect(0, 0, side, side);
    ctx.drawImage(bitmap, side / 2 - w / 2 + offset.x * k, side / 2 - h / 2 + offset.y * k, w, h);
  };

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const side = Math.round(VIEW * (window.devicePixelRatio || 1));
    if (canvas.width !== side) {
      canvas.width = side;
      canvas.height = side;
    }
    draw(canvas, side);
  });

  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!bitmap || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: offset };
  };
  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.id !== e.pointerId) return;
    setOffset(clamp({ x: drag.from.x + e.clientX - drag.x, y: drag.from.y + e.clientY - drag.y }));
  };
  const onPointerUp = (e: PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current?.id === e.pointerId) dragRef.current = null;
  };
  const onKeyDown = (e: KeyboardEvent<HTMLCanvasElement>) => {
    const step = e.shiftKey ? 24 : 6;
    const move = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!move) return;
    e.preventDefault();
    setOffset(clamp({ x: offset.x + move[0]!, y: offset.y + move[1]! }));
  };

  const use = async () => {
    if (!bitmap || busy) return;
    setBusy(true);
    try {
      // Never larger than the picture itself: a small one is not blown up to 512.
      const side = Math.max(1, Math.min(OUT_MAX, Math.round(Math.min(bitmap.width, bitmap.height) / zoom)));
      const canvas = document.createElement("canvas");
      canvas.width = side;
      canvas.height = side;
      draw(canvas, side);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("no image");
      onDone(new File([blob], "avatar.png", { type: "image/png" }));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.stage)}>
        {failed ? (
          <span {...stylex.props(styles.failed)}>{t("avatar.unreadable")}</span>
        ) : (
          <canvas
            ref={canvasRef}
            {...stylex.props(styles.canvas)}
            style={{ width: VIEW, height: VIEW }}
            role="img"
            aria-label={t("avatar.cropHint")}
            tabIndex={0}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onKeyDown={onKeyDown}
          />
        )}
      </div>
      <div {...stylex.props(styles.side)}>
        <span {...stylex.props(styles.hint)}>{t("avatar.cropHint")}</span>
        <Slider
          aria-label={t("avatar.zoom")}
          value={zoom}
          min={1}
          max={MAX_ZOOM}
          step={0.01}
          disabled={!bitmap}
          onValueChange={(next) => {
            setZoom(next);
            setOffset((current) => clamp(current, next));
          }}
        />
        <div {...stylex.props(styles.actions)}>
          <Button size="sm" variant="secondary" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button size="sm" loading={busy} disabled={!bitmap} onClick={() => void use()}>
            {t("avatar.use")}
          </Button>
        </div>
      </div>
    </div>
  );
}

const styles = stylex.create({
  root: { display: "flex", alignItems: "center", gap: 20 },
  stage: {
    flex: "none",
    display: "grid",
    placeItems: "center",
    width: VIEW,
    height: VIEW,
    borderRadius: VIEW / 4,
    overflow: "hidden",
    backgroundColor: colors.chip,
  },
  canvas: {
    display: "block",
    touchAction: "none",
    outline: { default: "none", ":focus-visible": `2px solid ${colors.focus}` },
    outlineOffset: -2,
    borderRadius: VIEW / 4,
  },
  failed: { paddingInline: 16, fontSize: 12.5, color: colors.muted, textAlign: "center" },
  side: { display: "flex", flexDirection: "column", gap: 12, flex: 1, minWidth: 0 },
  hint: { fontSize: 12.5, lineHeight: "17px", color: colors.muted },
  actions: { display: "flex", justifyContent: "flex-end", gap: 8 },
});
