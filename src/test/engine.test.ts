import { describe, expect, it } from "vitest";
import { analyze, finalDecision, isChoppy, type Analysis } from "@/lib/engine";

const eng = (direction: Analysis["direction"], confidence: number) => ({ direction, confidence } as Analysis);

describe("90% entry gate", () => {
  it("waits when the engine is below 90%", () => expect(finalDecision(eng("ESPERAR", 85), null)).toBe("ESPERAR"));
  it("enters when the engine reaches 90% and AI is off", () => expect(finalDecision(eng("COMPRA", 92), null)).toBe("COMPRA"));
  it("waits when AI confidence is under 90%", () => expect(finalDecision(eng("VENTA", 95), { direction: "VENTA", confidence: 88 })).toBe("ESPERAR"));
  it("waits when AI disagrees", () => expect(finalDecision(eng("COMPRA", 95), { direction: "VENTA", confidence: 95 })).toBe("ESPERAR"));
  it("enters when both agree at 90%+", () => expect(finalDecision(eng("VENTA", 91), { direction: "VENTA", confidence: 90 })).toBe("VENTA"));
  it("rejects a buy label when actual engine confidence is below 90", () => expect(finalDecision(eng("COMPRA", 89), { direction: "COMPRA", confidence: 99 })).toBe("ESPERAR"));
  it("never weakens the 90% minimum with a saved lower setting", () => expect(finalDecision(eng("VENTA", 85), null, 80)).toBe("ESPERAR"));
  it("rejects invalid AI confidence", () => expect(finalDecision(eng("COMPRA", 95), { direction: "COMPRA", confidence: Infinity })).toBe("ESPERAR"));
  it("honors hard blockers even if a direction was supplied", () => expect(finalDecision({ ...eng("COMPRA", 99), checks: [{ name: "Bloqueo", vote: 0, weight: 0, detail: "Mercado lateral" }] }, null)).toBe("ESPERAR"));
});

describe("escudo anti-dojis", () => {
  const trend = Array.from({ length: 60 }, (_, i) => ({ t: i, v: 0, o: 100 + i, c: 101 + i, h: 101.2 + i, l: 99.8 + i }));
  const doji = (p: number) => ({ t: 0, v: 0, o: p, c: p + 0.05, h: p + 1, l: p - 1 });
  it("detecta 4 de 5 velas de indecisión", () => expect(isChoppy([...trend, doji(161), doji(161), trend[59]!, doji(161), doji(161)])).toBe(true));
  it("no frena un mercado con velas de cuerpo", () => expect(isChoppy([...trend, doji(161), doji(161)])).toBe(false));
  it("bloquea la entrada cuando el mercado está errático", () => {
    const a = analyze([...trend, doji(161), doji(161), doji(161), doji(161), doji(161)])!;
    expect(a.checks.some((c) => c.name === "Bloqueo" && c.detail.includes("errático"))).toBe(true);
    expect(finalDecision(a, null)).toBe("ESPERAR");
  });
});
