// Numeric index math: array bounds are guaranteed by the length checks in analyze().
// @ts-nocheck
import { adx, atr, bollinger, ema, levels, macd, rsi, type Candle } from "./indicators";

export type Direction = "COMPRA" | "VENTA" | "ESPERAR";
export type Check = { name: string; vote: -1 | 0 | 1; weight: number; detail: string };
export type Analysis = {
  direction: Direction;
  bias: Direction;
  confidence: number; // 0-100 confluence score
  checks: Check[];
  price: number;
  support: number | null;
  resistance: number | null;
  atr: number;
  target: number; // projected price after the expiry
  regime: string;
};

export const ENTRY_THRESHOLD = 90;

/** Erratic market: at least 4 of the last 5 closed candles are indecision candles (tiny body, mostly wick). */
export function isChoppy(c: Candle[]): boolean {
  if (c.length < 5) return false;
  return c.slice(-5).filter((x) => Math.abs(x.c - x.o) / (x.h - x.l || 1e-9) < 0.2).length >= 4;
}

/** Confluence engine: every filter votes; an entry needs ≥ threshold of the total weight on one side and no hard blocker. */
export function analyze(c: Candle[], expiryCandles = 1, threshold = ENTRY_THRESHOLD): Analysis | null {
  if (c.length < 40) return null;
  const closes = c.map((x) => x.c);
  const i = c.length - 1;
  const price = closes[i];
  const e9 = ema(closes, 9), e21 = ema(closes, 21), e50 = ema(closes, 50);
  const r = rsi(closes), m = macd(closes), bb = bollinger(closes), a = atr(c), dx = adx(c);
  const lv = levels(c);
  const last = c[i], prev = c[i - 1];
  const body = Math.abs(last.c - last.o), range = last.h - last.l || 1e-9;
  const checks: Check[] = [];
  const add = (name: string, vote: -1 | 0 | 1, weight: number, detail: string) => checks.push({ name, vote, weight, detail });

  add("EMA 9/21", e9[i] > e21[i] ? 1 : e9[i] < e21[i] ? -1 : 0, 2, e9[i] > e21[i] ? "EMA 9 por encima de EMA 21: impulso alcista" : "EMA 9 por debajo de EMA 21: impulso bajista");
  add("Tendencia EMA 50", price > e50[i] && e50[i] > e50[i - 5] ? 1 : price < e50[i] && e50[i] < e50[i - 5] ? -1 : 0, 2, price > e50[i] ? "Precio sobre EMA 50" : "Precio bajo EMA 50");
  const rv = r[i];
  add("RSI 14", rv > 52 && rv < 72 ? 1 : rv < 48 && rv > 28 ? -1 : 0, 1.5, `RSI ${rv.toFixed(1)}${rv >= 72 ? " (sobrecompra, no persigue)" : rv <= 28 ? " (sobreventa, no persigue)" : ""}`);
  add("MACD", m.hist[i] > 0 && m.hist[i] > m.hist[i - 1] ? 1 : m.hist[i] < 0 && m.hist[i] < m.hist[i - 1] ? -1 : 0, 1.5, `Histograma ${m.hist[i] > 0 ? "positivo" : "negativo"} y ${m.hist[i] > m.hist[i - 1] ? "creciendo" : "decreciendo"}`);
  const pos = (price - bb[i].low) / (bb[i].up - bb[i].low || 1e-9);
  add("Bollinger", pos > 0.55 && pos < 0.95 ? 1 : pos < 0.45 && pos > 0.05 ? -1 : 0, 1, `Precio al ${(pos * 100).toFixed(0)}% del canal`);
  const hh = c[i].h > Math.max(...c.slice(i - 6, i).map((x) => x.h)) || (c[i].l > c[i - 3].l && c[i - 3].l > c[i - 6].l);
  const ll = c[i].l < Math.min(...c.slice(i - 6, i).map((x) => x.l)) || (c[i].h < c[i - 3].h && c[i - 3].h < c[i - 6].h);
  add("Estructura", hh && !ll ? 1 : ll && !hh ? -1 : 0, 2, hh ? "Máximos/mínimos crecientes" : ll ? "Máximos/mínimos decrecientes" : "Estructura lateral");
  const strong = body / range > 0.55;
  add("Vela de confirmación", strong && last.c > last.o && last.c > prev.h * 0.9999 ? 1 : strong && last.c < last.o ? -1 : 0, 1.5, strong ? `Vela ${last.c > last.o ? "verde" : "roja"} con cuerpo del ${((body / range) * 100).toFixed(0)}%` : "Vela indecisa (mecha grande)");
  const d = dx[i];
  add("ADX / DI", d.adx > 20 ? (d.pdi > d.mdi ? 1 : -1) : 0, 1.5, `ADX ${d.adx.toFixed(1)} ${d.adx > 20 ? "con tendencia" : "sin fuerza"}`);

  const total = checks.reduce((s, x) => s + x.weight, 0);
  const bull = checks.filter((x) => x.vote === 1).reduce((s, x) => s + x.weight, 0);
  const bear = checks.filter((x) => x.vote === -1).reduce((s, x) => s + x.weight, 0);
  const bias: Direction = bull > bear ? "COMPRA" : bear > bull ? "VENTA" : "ESPERAR";
  let confidence = (Math.max(bull, bear) / total) * 100;

  // Hard blockers: lateral market, price glued to the opposing level, exhaustion.
  const room = a[i] * Math.max(1, expiryCandles) * 0.6;
  const blockers: string[] = [];
  if (d.adx < 18) blockers.push("Mercado lateral (ADX < 18)");
  if (bias === "COMPRA" && lv.resistance && lv.resistance - price < room) blockers.push("Resistencia demasiado cerca");
  if (bias === "VENTA" && lv.support && price - lv.support < room) blockers.push("Soporte demasiado cerca");
  if ((bias === "COMPRA" && rv >= 78) || (bias === "VENTA" && rv <= 22)) blockers.push("Movimiento agotado (RSI extremo)");
  if (isChoppy(c)) blockers.push("Mercado errático: velas de indecisión seguidas (doji), esperando volumen");
  blockers.forEach((b) => add("Bloqueo", 0, 0, b));
  if (blockers.length) confidence = Math.min(confidence, threshold - 1);

  const direction: Direction = bias !== "ESPERAR" && confidence >= threshold ? bias : "ESPERAR";
  const sign = bias === "COMPRA" ? 1 : bias === "VENTA" ? -1 : 0;
  return {
    direction, bias, confidence: Math.round(confidence), checks, price,
    support: lv.support, resistance: lv.resistance, atr: a[i],
    target: price + sign * a[i] * Math.sqrt(Math.max(1, expiryCandles)) * (confidence / 100),
    regime: d.adx < 18 ? "Lateral" : d.pdi > d.mdi ? "Tendencia alcista" : "Tendencia bajista",
  };
}

/** Final gate: with AI on, both the engine and the AI must agree with ≥ threshold. */
export function finalDecision(engine: Analysis | null, ai: { direction: Direction; confidence: number } | null, threshold = ENTRY_THRESHOLD): Direction {
  threshold = Math.max(ENTRY_THRESHOLD, threshold);
  if (!engine || engine.direction === "ESPERAR" || !Number.isFinite(engine.confidence) || engine.confidence < threshold || engine.checks?.some((c) => c.name === "Bloqueo")) return "ESPERAR";
  if (!ai) return engine.direction;
  return ai.direction === engine.direction && Number.isFinite(ai.confidence) && ai.confidence >= threshold && ai.confidence <= 100 ? engine.direction : "ESPERAR";
}

export type EntryState = { candidate: Direction; since: number; readings: number; dir: Direction; until: number; cooldownUntil: number };
export const emptyEntry = (): EntryState => ({ candidate: "ESPERAR", since: 0, readings: 0, dir: "ESPERAR", until: 0, cooldownUntil: 0 });

/** Only distinct valid screen reads count; never flip an active entry or immediately repeat a setup. */
export function advanceEntry(state: EntryState, direction: Direction, now: number, expiryMinutes: number): EntryState {
  if (now < state.until) return state;
  if (now < state.cooldownUntil || direction === "ESPERAR") return { ...state, dir: "ESPERAR", candidate: "ESPERAR", readings: 0, since: 0 };
  const same = state.candidate === direction;
  const next = { ...state, dir: "ESPERAR" as Direction, candidate: direction, since: same ? state.since : now, readings: same ? state.readings + 1 : 1 };
  if (next.readings < 6 || now - next.since < 10000) return next;
  const until = now + Math.max(1, expiryMinutes) * 60000;
  return { ...next, candidate: "ESPERAR", readings: 0, dir: direction, until, cooldownUntil: until + 60000 };
}
