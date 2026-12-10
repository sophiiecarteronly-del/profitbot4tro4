import { describe, expect, it } from "vitest";
import { readCandles } from "@/lib/screenReader";

function img(W: number, H: number, rects: [number, number, number, number, [number, number, number]][]) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (const [x0, x1, y0, y1, [r, g, b]] of rects)
    for (let x = x0; x < x1; x++) for (let y = y0; y < y1; y++) { const i = (y * W + x) * 4; data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255; }
  return { width: W, height: H, data } as ImageData;
}

describe("reading candles from the Binomo screen", () => {
  it("detects a green then a red candle in order with correct direction", () => {
    const c = readCandles(img(40, 100, [[5, 11, 30, 60, [20, 200, 100]], [20, 26, 40, 80, [230, 50, 60]]]));
    expect(c).toHaveLength(2);
    expect(c[0]!.c).toBeGreaterThan(c[0]!.o);
    expect(c[1]!.c).toBeLessThan(c[1]!.o);
  });
});
