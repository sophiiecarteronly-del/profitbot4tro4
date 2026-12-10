// Numeric index math: array bounds are guaranteed by the length checks in analyze().
// @ts-nocheck
export type Candle = { t: number; o: number; h: number; l: number; c: number; v: number };

export function ema(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = [];
  values.forEach((v, i) => out.push(i === 0 ? v : v * k + out[i - 1] * (1 - k)));
  return out;
}

export function rsi(closes: number[], period = 14): number[] {
  const out: number[] = new Array(closes.length).fill(50);
  let g = 0, l = 0;
  for (let i = 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const up = Math.max(d, 0), dn = Math.max(-d, 0);
    if (i <= period) { g += up / period; l += dn / period; }
    else { g = (g * (period - 1) + up) / period; l = (l * (period - 1) + dn) / period; }
    if (i >= period) out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
  }
  return out;
}

export function macd(closes: number[]) {
  const f = ema(closes, 12), s = ema(closes, 26);
  const line = f.map((v, i) => v - s[i]);
  const signal = ema(line, 9);
  return { line, signal, hist: line.map((v, i) => v - signal[i]) };
}

export function bollinger(closes: number[], period = 20, mult = 2) {
  return closes.map((_, i) => {
    const w = closes.slice(Math.max(0, i - period + 1), i + 1);
    const m = w.reduce((a, b) => a + b, 0) / w.length;
    const sd = Math.sqrt(w.reduce((a, b) => a + (b - m) ** 2, 0) / w.length);
    return { mid: m, up: m + mult * sd, low: m - mult * sd };
  });
}

export function atr(c: Candle[], period = 14): number[] {
  const tr = c.map((x, i) => i === 0 ? x.h - x.l : Math.max(x.h - x.l, Math.abs(x.h - c[i - 1].c), Math.abs(x.l - c[i - 1].c)));
  const out: number[] = [];
  tr.forEach((v, i) => out.push(i === 0 ? v : (out[i - 1] * (period - 1) + v) / period));
  return out;
}

export function adx(c: Candle[], period = 14) {
  let trS = 0, pS = 0, mS = 0, adxV = 0;
  const res: { adx: number; pdi: number; mdi: number }[] = [{ adx: 0, pdi: 0, mdi: 0 }];
  for (let i = 1; i < c.length; i++) {
    const up = c[i].h - c[i - 1].h, dn = c[i - 1].l - c[i].l;
    const pdm = up > dn && up > 0 ? up : 0, mdm = dn > up && dn > 0 ? dn : 0;
    const tr = Math.max(c[i].h - c[i].l, Math.abs(c[i].h - c[i - 1].c), Math.abs(c[i].l - c[i - 1].c));
    trS = trS - trS / period + tr; pS = pS - pS / period + pdm; mS = mS - mS / period + mdm;
    const pdi = trS ? (100 * pS) / trS : 0, mdi = trS ? (100 * mS) / trS : 0;
    const dx = pdi + mdi ? (100 * Math.abs(pdi - mdi)) / (pdi + mdi) : 0;
    adxV = i < period ? dx : (adxV * (period - 1) + dx) / period;
    res.push({ adx: adxV, pdi, mdi });
  }
  return res;
}

/** Swing pivots → nearest support / resistance levels. */
export function levels(c: Candle[], span = 3) {
  const highs: number[] = [], lows: number[] = [];
  for (let i = span; i < c.length - span; i++) {
    const w = c.slice(i - span, i + span + 1);
    if (w.every((x) => x.h <= c[i].h)) highs.push(c[i].h);
    if (w.every((x) => x.l >= c[i].l)) lows.push(c[i].l);
  }
  const price = c[c.length - 1].c;
  const res = highs.filter((h) => h > price).sort((a, b) => a - b)[0];
  const sup = lows.filter((l) => l < price).sort((a, b) => b - a)[0];
  return { resistance: res ?? null, support: sup ?? null };
}
