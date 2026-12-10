import { describe, expect, it } from "vitest";
import { finalDecision, type Analysis } from "@/lib/engine";

const eng = (direction: Analysis["direction"], confidence: number) => ({ direction, confidence } as Analysis);

describe("90% entry gate", () => {
  it("waits when the engine is below 90%", () => expect(finalDecision(eng("ESPERAR", 85), null)).toBe("ESPERAR"));
  it("enters when the engine reaches 90% and AI is off", () => expect(finalDecision(eng("COMPRA", 92), null)).toBe("COMPRA"));
  it("waits when AI confidence is under 90%", () => expect(finalDecision(eng("VENTA", 95), { direction: "VENTA", confidence: 88 })).toBe("ESPERAR"));
  it("waits when AI disagrees", () => expect(finalDecision(eng("COMPRA", 95), { direction: "VENTA", confidence: 95 })).toBe("ESPERAR"));
  it("enters when both agree at 90%+", () => expect(finalDecision(eng("VENTA", 91), { direction: "VENTA", confidence: 90 })).toBe("VENTA"));
});
