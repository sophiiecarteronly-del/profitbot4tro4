import { describe, expect, it } from "vitest";
import { advanceEntry, emptyEntry, type Analysis } from "@/lib/engine";
import { chartFingerprint, closedChart, finishObservation, sessionAllows, type Observation, type Sample, type TradingSession } from "@/lib/trading-session";
import type { Candle } from "@/lib/indicators";

const analysis = { direction: "COMPRA", bias: "COMPRA", confidence: 95, regime: "Tendencia alcista", checks: [], support: null, resistance: null } as unknown as Analysis;
const candles: Candle[] = Array.from({ length: 45 }, (_, t) => ({ t, o: 100 + t, h: 102 + t, l: 99 + t, c: 101 + t, v: 0 }));
const samples: Sample[] = Array.from({ length: 16 }, (_, i) => ({ at: i * 2000, candles, analysis }));
const five = finishObservation(5, samples, 30000)!;
const fifteen: Observation = { ...five, timeframe: 15 };
const session: TradingSession = { five, fifteen, startedAt: 30000, until: 1830000, platform: "Binomo" };

describe("selective and stable entries", () => {
  it("does not signal on alternating buy/sell reads", () => {
    let state = emptyEntry();
    for (let i = 0; i < 40; i++) state = advanceEntry(state, i % 2 ? "COMPRA" : "VENTA", i * 2000, 1);
    expect(state.dir).toBe("ESPERAR");
  });
  it("requires sustained confirmation, holds until expiry and blocks rapid repeat entries", () => {
    let state = emptyEntry();
    for (let i = 0; i < 5; i++) state = advanceEntry(state, "COMPRA", i * 2000, 1);
    expect(state.dir).toBe("ESPERAR");
    state = advanceEntry(state, "COMPRA", 10000, 1);
    expect(state.dir).toBe("COMPRA");
    expect(advanceEntry(state, "VENTA", 13000, 1).dir).toBe("COMPRA");
    expect(advanceEntry(state, "VENTA", 72000, 1).dir).toBe("ESPERAR");
  });
  it("ignores the still forming candle for the engine and AI snapshot identity", () => {
    const changed = candles.map((c, i) => i === candles.length - 1 ? { ...c, c: 1000, h: 1001 } : c);
    expect(chartFingerprint(changed)).toBe(chartFingerprint(candles));
    expect(closedChart(changed, 90)).toEqual(closedChart(candles, 90));
  });
});

describe("30-second reviews and 30-minute trading session", () => {
  it("keeps a completed review only after 30 seconds of readable samples", () => {
    expect(finishObservation(5, samples.slice(0, -1), 28000)).toBeNull();
    expect(five.timeframe).toBe(5);
    expect(five.readings).toBe(16);
  });
  it("does not finish a review when the shared screen has stopped", () => {
    expect(finishObservation(15, samples, 40000)).toBeNull();
    expect(finishObservation(15, [samples[0]!, samples[15]!], 30000)).toBeNull();
  });
  it("only allows matching higher timeframes during the 30-minute session", () => {
    expect(sessionAllows(session, "COMPRA", 31000, "Binomo")).toBe(true);
    expect(sessionAllows(session, "VENTA", 31000, "Binomo")).toBe(false);
    expect(sessionAllows(session, "COMPRA", 1830000, "Binomo")).toBe(false);
    expect(sessionAllows(null, "COMPRA", 31000, "Binomo")).toBe(false);
    expect(sessionAllows(session, "COMPRA", 31000, "Stockity")).toBe(false);
  });
  it("blocks entries when a larger timeframe is lateral or inconsistent", () => {
    expect(sessionAllows({ ...session, fifteen: { ...fifteen, analysis: { ...analysis, regime: "Lateral" } } }, "COMPRA", 31000, "Binomo")).toBe(false);
    const unstable = samples.map((s, i) => ({ ...s, analysis: { ...analysis, bias: i % 2 ? "COMPRA" as const : "VENTA" as const } }));
    expect(finishObservation(5, unstable, 30000)?.analysis.bias).toBe("ESPERAR");
  });
});