import type { Candle } from "./indicators";
import type { Direction } from "./engine";

export type LiquidityZone = { kind: "OB" | "FVG" | "IFVG"; low: number; high: number; index: number; direction: Direction };
export type LiquidityReading = { zones: LiquidityZone[]; sweep: string; displacement: string; amd: string; scenario: string };

/** Bounded, price-action heuristics on closed pixel candles; never measures money or issues an entry. */
export function analyzeLiquidity(input: Candle[]): LiquidityReading {
  const c = input.slice(-100);
  const zones: LiquidityZone[] = [];
  const last = c.at(-1);
  if (!last || c.length < 12) return { zones, sweep: "Sin suficientes velas cerradas", displacement: "Sin lectura", amd: "Sin estructura suficiente", scenario: "Esperar una lectura legible; no es una señal de entrada." };
  const reference = c.slice(-9, -1);
  const high = Math.max(...reference.map((x) => x.h)), low = Math.min(...reference.map((x) => x.l));
  const sweepHigh = last.h > high && last.c < high;
  const sweepLow = last.l < low && last.c > low;
  const averageBody = reference.reduce((s, x) => s + Math.abs(x.c - x.o), 0) / reference.length;
  const body = Math.abs(last.c - last.o), range = last.h - last.l;
  const displaced = averageBody > 0 && body >= averageBody * 1.5 && range > 0 && body / range >= 0.6;
  for (let i = 2; i < c.length; i++) {
    const left = c[i - 2]!, middle = c[i - 1]!, right = c[i]!;
    const bullishGap = right.l > left.h, bearishGap = right.h < left.l;
    if (bullishGap || bearishGap) {
      const lo = bullishGap ? left.h : right.h, hi = bullishGap ? right.l : left.l;
      const later = c.slice(i + 1);
      const invalidated = later.findIndex((x) => bullishGap ? x.c < lo : x.c > hi);
      // A close through the opposite edge inverts the gap; a later reversal retires it.
      const reinvalidated = invalidated >= 0 && later.slice(invalidated + 1).some((x) => bullishGap ? x.c > hi : x.c < lo);
      const filled = invalidated < 0 && later.some((x) => bullishGap ? x.l <= lo : x.h >= hi);
      if (!reinvalidated && !filled) zones.push({ kind: invalidated >= 0 ? "IFVG" : "FVG", low: lo, high: hi, index: i - 2, direction: (bullishGap !== (invalidated >= 0)) ? "COMPRA" : "VENTA" });
    }
    const typical = c.slice(Math.max(0, i - 8), i).reduce((s, x) => s + Math.abs(x.c - x.o), 0) / Math.min(i, 8);
    const impulse = Math.abs(right.c - right.o) > typical * 1.5 && Math.abs(right.c - right.o) / (right.h - right.l || 1) > 0.6;
    const up = right.c > right.o && middle.c < middle.o && right.c > Math.max(left.h, middle.h);
    const down = right.c < right.o && middle.c > middle.o && right.c < Math.min(left.l, middle.l);
    if (impulse && (up || down) && !c.slice(i + 1).some((x) => up ? x.c < middle.l : x.c > middle.h)) zones.push({ kind: "OB", low: middle.l, high: middle.h, index: i - 1, direction: up ? "COMPRA" : "VENTA" });
  }
  const averageRange = reference.reduce((s, x) => s + x.h - x.l, 0) / reference.length;
  const compact = high - low <= averageRange * 3;
  const recentSweep = c.slice(-4).some((x, i) => {
    const before = c.slice(Math.max(0, c.length - 4 + i - 8), c.length - 4 + i);
    if (before.length < 8) return false;
    const h = Math.max(...before.map((v) => v.h)), l = Math.min(...before.map((v) => v.l));
    return (x.h > h && x.c < h) || (x.l < l && x.c > l);
  });
  return {
    zones: zones.slice(-12),
    sweep: sweepHigh && sweepLow ? "Barrido de ambos extremos: indecisión" : sweepHigh ? "Posible toma de liquidez sobre máximos: rechazo" : sweepLow ? "Posible toma de liquidez bajo mínimos: rechazo" : "Sin barrido confirmado en la última vela",
    displacement: displaced ? `Desplazamiento ${last.c > last.o ? "alcista" : "bajista"}: cuerpo ${(body / averageBody).toFixed(1)}× la media. No mide capital.` : "Sin desplazamiento fuerte; inyección de capital no verificable",
    amd: recentSweep && displaced && (last.c > high || last.c < low) ? "Posible distribución tras barrido; acumulación previa no confirmada" : sweepHigh || sweepLow ? "Posible manipulación / barrido; esperar salida del rango" : compact ? "Posible acumulación: rango compacto, aún sin confirmación" : "AMD no confirmado: falta una secuencia clara",
    scenario: sweepHigh && !sweepLow ? "Observar rechazo bajo máximos y retesteo; no vender solo por el barrido." : sweepLow && !sweepHigh ? "Observar recuperación de mínimos y retesteo; no comprar solo por el barrido." : "Esperar barrido, desplazamiento y retesteo coherentes. Los patrones no habilitan entradas.",
  };
}