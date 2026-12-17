import type { Candle } from "./indicators";

export type Crop = { left: number; right: number; top: number; bottom: number }; // % of frame cut on each side
export const DEFAULT_CROP: Crop = { left: 3, right: 22, top: 14, bottom: 12 };

const isGreen = (r: number, g: number, b: number) => g > 90 && g > r + 40 && g > b + 10;
const isRed = (r: number, g: number, b: number) => r > 110 && r > g + 50 && r > b + 30;

/**
 * Reads candles straight from the pixels of the shared Binomo chart.
 * Price is the inverted pixel height, so all indicators are relative to the real chart.
 */
export function readCandles(img: ImageData): Candle[] {
  const { width: W, height: H, data } = img;
  const cols: { kind: 0 | 1 | -1; top: number; bot: number; n: number }[] = [];
  for (let x = 0; x < W; x++) {
    let g = 0, r = 0, top = H, bot = -1;
    for (let y = 0; y < H; y++) {
      const i = (y * W + x) * 4, R = data[i]!, G = data[i + 1]!, B = data[i + 2]!;
      const gr = isGreen(R, G, B), rd = !gr && isRed(R, G, B);
      if (gr || rd) { if (gr) g++; else r++; top = Math.min(top, y); bot = y; }
    }
    const n = g + r;
    cols.push({ kind: n < 2 ? 0 : g >= r ? 1 : -1, top, bot, n });
  }
  const candles: Candle[] = [];
  let x = 0;
  while (x < W) {
    if (!cols[x]!.kind) { x++; continue; }
    const kind = cols[x]!.kind, run: typeof cols = [];
    while (x < W && cols[x]!.kind === kind) run.push(cols[x++]!);
    if (run.length < 2) continue; // noise, text or a single wick pixel line
    const maxN = Math.max(...run.map((c) => c.n));
    const body = run.filter((c) => c.n >= maxN * 0.6 && c.n > 0);
    const wickTop = Math.min(...run.map((c) => c.top)), wickBot = Math.max(...run.map((c) => c.bot));
    // body: columns of the run that are not just the wick → use the narrowest common span
    const bTop = Math.max(...body.map((c) => c.top)), bBot = Math.min(...body.map((c) => c.bot));
    const hi = H - wickTop, lo = H - wickBot, bHi = H - Math.min(bTop, bBot), bLo = H - Math.max(bTop, bBot);
    candles.push({ t: candles.length, o: kind === 1 ? bLo : bHi, c: kind === 1 ? bHi : bLo, h: hi, l: lo, v: 0 });
  }
  return candles.slice(-100);
}

let shared: HTMLCanvasElement | undefined;

export function grabFrame(video: HTMLVideoElement, crop: Crop): ImageData | null {
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vw) return null;
  const sx = (vw * crop.left) / 100, sy = (vh * crop.top) / 100;
  const sw = vw * (1 - (crop.left + crop.right) / 100), sh = vh * (1 - (crop.top + crop.bottom) / 100);
  const scale = Math.min(1, 900 / sw);
  // Reused canvas: creating one every 2 s for hours piled up memory and slowed the analysis.
  const cv = (shared ??= document.createElement("canvas"));
  cv.width = Math.round(sw * scale); cv.height = Math.round(sh * scale);
  const g = cv.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(video, sx, sy, sw, sh, 0, 0, cv.width, cv.height);
  return g.getImageData(0, 0, cv.width, cv.height);
}

/** Turns a rectangle dragged over the shared screen (in % of the frame) into a crop; too-small drags are ignored. */
export function cropFromBox(b: { x0: number; y0: number; x1: number; y1: number }): Crop | null {
  const pct = (n: number) => Math.round(Math.min(100, Math.max(0, n)));
  const left = pct(Math.min(b.x0, b.x1)), right = 100 - pct(Math.max(b.x0, b.x1)), top = pct(Math.min(b.y0, b.y1)), bottom = 100 - pct(Math.max(b.y0, b.y1));
  return 100 - left - right < 10 || 100 - top - bottom < 10 ? null : { left, right, top, bottom };
}
