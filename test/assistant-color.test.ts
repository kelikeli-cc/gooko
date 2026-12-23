import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { readAssistant, saveAssistant } from "../src/assistant.ts";
import { decodePng, withTint } from "../src/avatar-hue.ts";
import type { AvatarArt } from "../src/protocol.ts";
import { ASSISTANT_COLORS, assistantTint, hueOfArt, hueOfPixels } from "../src/shared/assistant-color.ts";
import { scratch, TEST_USER, testHome } from "./helpers.ts";

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const v = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

test("whatever the hue, a person's message and the send arrow can be read in both themes", () => {
  for (let hue = 0; hue < 360; hue++) {
    for (const shades of Object.values(assistantTint(hue))) {
      assert.ok(contrast("#ffffff", shades.bubble) > 7, `bubble at ${hue}: ${shades.bubble}`);
      assert.ok(contrast("#ffffff", shades.bubbleHover) > 4.5, `hovered bubble at ${hue}: ${shades.bubbleHover}`);
      assert.ok(contrast(shades.onSend, shades.send) > 4.5, `send at ${hue}: ${shades.send}`);
    }
  }
});

test("the colors a person can choose are told apart in the dark bubble", () => {
  const bubbles = Object.values(ASSISTANT_COLORS).map((hue) => assistantTint(hue).dark.bubble);
  const channels = (hex: string) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
  for (const [i, a] of bubbles.entries()) {
    for (const b of bubbles.slice(i + 1)) {
      const apart = Math.hypot(...channels(a).map((v, k) => v - channels(b)[k]!));
      assert.ok(apart > 12, `${a} and ${b}`);
    }
  }
});

/** A picture of `side` × `side` painted by `paint`. */
function picture(side: number, paint: (x: number, y: number) => readonly [number, number, number, number]) {
  const rgba = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) rgba.set(paint(x, y), (y * side + x) * 4);
  return rgba;
}

test("a picture's color is its strong one, not its larger dark ground, a pale body or a speck", () => {
  const lime = [190, 245, 40, 255] as const;
  const navy = [8, 16, 30, 255] as const;
  const cream = [250, 243, 220, 255] as const;
  const mascot = picture(128, (_, y) => (y < 40 ? navy : y < 70 ? lime : cream));
  const hue = hueOfPixels(mascot, 128, 128);
  assert.ok(hue && hue > 110 && hue < 135, `${hue}`);
  const speck = picture(128, (x, y) => (x < 10 && y < 10 ? [255, 0, 0, 255] : cream));
  assert.equal(hueOfPixels(speck, 128, 128), undefined);
  // What shows through is no color of the picture's.
  assert.equal(
    hueOfPixels(
      picture(64, () => [255, 0, 0, 0]),
      64,
      64,
    ),
    undefined,
  );
});

test("a drawn avatar's color is its creature's, or for a gray one its cheeks'", () => {
  const near = (hue: number | undefined, wanted: number) => hue !== undefined && Math.abs(((hue - wanted + 540) % 360) - 180) < 25;
  const art = (body: string, accent: string): AvatarArt => ({
    v: 1,
    bg: "#1E1B3D",
    shapes: [
      { kind: "path", d: "M0 0 Z", fill: accent },
      { kind: "path", d: "M0 0 Z", fill: body },
      { kind: "circle", cx: 1, cy: 1, r: 1, fill: accent },
    ],
  });
  assert.ok(near(hueOfArt(art("#B9A7FF", "#FFD27A")), ASSISTANT_COLORS.violet));
  assert.ok(near(hueOfArt(art("#F2F2F2", "#FF7A7A")), ASSISTANT_COLORS.red));
  assert.equal(hueOfArt(art("#F2F2F2", "#202020")), undefined);
});

/** A PNG of `pixels` (each row's bytes) with every row under `filter`. */
function pngOf(pixels: Uint8Array, side: number, filter: number): Buffer {
  const stride = side * 4;
  const rows = Buffer.alloc((stride + 1) * side);
  for (let y = 0; y < side; y++) {
    rows[y * (stride + 1)] = filter;
    for (let i = 0; i < stride; i++) {
      const at = (dy: number, di: number) => (y - dy >= 0 && i - di >= 0 ? pixels[(y - dy) * stride + i - di]! : 0);
      const [left, up, corner] = [at(0, 4), at(1, 0), at(1, 4)];
      const guess = left + up - corner;
      const [dl, du, dc] = [Math.abs(guess - left), Math.abs(guess - up), Math.abs(guess - corner)];
      const paeth = dl <= du && dl <= dc ? left : du <= dc ? up : corner;
      rows[y * (stride + 1) + 1 + i] = at(0, 0) - [0, left, up, (left + up) >> 1, paeth][filter]!;
    }
  }
  const chunk = (type: string, body: Buffer) => {
    const out = Buffer.alloc(body.length + 12);
    out.writeUInt32BE(body.length, 0);
    out.write(type, 4, "latin1");
    body.copy(out, 8);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(side, 0);
  head.writeUInt32BE(side, 4);
  head.set([8, 6, 0, 0, 0], 8);
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([signature, chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

test("a PNG is read back to its pixels under each of the five row filters", () => {
  const pixels = picture(16, (x, y) => [x * 16, y * 16, (x * y) % 256, 255 - x]);
  for (const filter of [0, 1, 2, 3, 4]) assert.deepEqual(decodePng(pngOf(pixels, 16, filter))?.rgba, pixels, `filter ${filter}`);
});

test("a chosen color stays through other changes and a new avatar, and goes back to the avatar's", () => {
  const home = testHome(join(scratch("assistant-color"), "home"));
  const { assistant } = saveAssistant(home, { userId: TEST_USER, name: "Pip", avatar: { kind: "preset", id: "starlight" } });
  const id = assistant.id;
  const bubble = () => withTint(home, readAssistant(home, TEST_USER, id)!).tint!.dark.bubble;
  const pink = bubble();
  saveAssistant(home, { userId: TEST_USER, id, name: "Pip", color: "green" });
  const green = bubble();
  assert.equal(green, assistantTint(ASSISTANT_COLORS.green).dark.bubble);
  saveAssistant(home, { userId: TEST_USER, id, name: "Pippa", avatar: null });
  assert.equal(bubble(), green);
  saveAssistant(home, { userId: TEST_USER, id, name: "Pippa", avatar: { kind: "preset", id: "starlight" }, color: null });
  assert.equal(bubble(), pink);
  assert.throws(() => saveAssistant(home, { userId: TEST_USER, id, name: "Pippa", color: "mauve" }), /No such color/);
});
