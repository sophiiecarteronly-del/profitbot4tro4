import { analyze, type Analysis, type Direction } from "./engine";
import type { Candle } from "./indicators";

export type Observation = { timeframe: 5 | 15; candles: Candle[]; analysis: Analysis; readings: number; startedAt: number; completedAt: number; summary: string };
export type Sample = { at: number; candles: Candle[]; analysis: Analysis };
export type TradingSession = { five: Observation; fifteen: Observation; startedAt: number; until: number; platform: string };

export function closedChart(candles: Candle[], threshold: number): Analysis | null {
  return analyze(candles.slice(0, -1), 1, Math.max(90, threshold));
}

export function chartFingerprint(candles: Candle[]): string {
  return candles.slice(0, -1).map(({ o, h, l, c }) => `${o}/${h}/${l}/${c}`).join(";");
}

/** A wall-clock timeout alone is not an observation if screen reading stopped. */
export function finishObservation(timeframe: 5 | 15, samples: Sample[], now: number): Observation | null {
  const first = samples[0], last = samples.at(-1);
  if (!first || !last || samples.length < 10 || last.at - first.at < 30000 || now - last.at > 4000) return null;
  const stable = samples.filter((s) => s.analysis.bias === last.analysis.bias).length / samples.length >= 0.8;
  const analysis = { ...last.analysis, bias: stable ? last.analysis.bias : "ESPERAR" as Direction };
  return { timeframe, candles: last.candles.slice(-100), analysis, readings: samples.length, startedAt: first.at, completedAt: last.at,
    summary: `${timeframe}m · ${analysis.regime} · sesgo ${analysis.bias} · ${samples.length} lecturas durante 30s. ${stable ? "Sesgo consistente." : "Sesgo cambiante: no habilita entradas."} ${analysis.support == null ? "Sin soporte detectado." : "Soporte detectado en el gráfico guardado."} ${analysis.resistance == null ? "Sin resistencia detectada." : "Resistencia detectada en el gráfico guardado."}` };
}

export function sessionAllows(session: TradingSession | null, direction: Direction, now: number, platform: string): boolean {
  if (!session || now >= session.until || platform !== session.platform || direction === "ESPERAR") return false;
  return [session.five, session.fifteen].every(({ analysis }) => analysis.bias === direction && analysis.regime !== "Lateral");
}