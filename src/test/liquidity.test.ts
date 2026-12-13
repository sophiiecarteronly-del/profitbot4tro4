import { describe, expect, it } from "vitest";
import { analyzeLiquidity } from "@/lib/liquidity";
import type { Candle } from "@/lib/indicators";
const candle = (o: number, h: number, l: number, c: number): Candle => ({ t: 0, o, h, l, c, v: 0 });
const base = () => Array.from({ length: 12 }, () => candle(10, 12, 8, 11));
describe("closed-chart liquidity interpretations", () => {
  it("requires readable history", () => expect(analyzeLiquidity([]).zones).toEqual([]));
  it("requires a close back inside for a high sweep", () => {
    expect(analyzeLiquidity([...base(), candle(11, 14, 10, 11)]).sweep).toContain("sobre máximos");
    expect(analyzeLiquidity([...base(), candle(11, 14, 10, 13)]).sweep).toContain("Sin barrido");
  });
  it("detects a low sweep", () => expect(analyzeLiquidity([...base(), candle(9, 11, 6, 9)]).sweep).toContain("bajo mínimos"));
  it("detects a three-candle gap and inverts it only after a close through", () => {
    const gap = [...base(), candle(11, 16, 10, 15), candle(15, 18, 14, 17)];
    expect(analyzeLiquidity(gap).zones.some((z) => z.kind === "FVG" && z.low === 12 && z.high === 14)).toBe(true);
    expect(analyzeLiquidity([...gap, candle(16, 17, 11, 11)]).zones.some((z) => z.kind === "IFVG" && z.direction === "VENTA")).toBe(true);
  });
  it("requires an opposite candle and a displacement break for an order block", () => {
    const c = [...base(), candle(11, 12, 8, 9), candle(9, 18, 9, 17)];
    expect(analyzeLiquidity(c).zones.some((z) => z.kind === "OB" && z.direction === "COMPRA")).toBe(true);
    expect(analyzeLiquidity(base()).zones.some((z) => z.kind === "OB")).toBe(false);
  });
  it("labels accumulation as provisional and never measures capital", () => {
    const r = analyzeLiquidity(base());
    expect(r.amd).toContain("Posible acumulación");
    expect(r.displacement).toContain("no verificable");
  });
  it("bounds work and output during long sessions", () => expect(analyzeLiquidity(Array.from({ length: 10000 }, () => candle(10, 12, 8, 11))).zones.length).toBeLessThanOrEqual(12));
});