// Advisory money management: it informs the trader and never changes or blocks the signal gate.
export type Trade = { t: number; res?: "win" | "loss" };
export type RiskStatus = "ok" | "meta" | "limite";

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Amount per trade: a percentage of the balance. */
export function stakeFor(balance: number, riskPct: number): number {
  if (!(balance > 0) || !(riskPct > 0)) return 0;
  return round2((balance * Math.min(100, riskPct)) / 100);
}

/** A win pays stake × payout%, a loss costs the whole stake; unmarked trades do not count. */
export function sessionPnl(trades: Trade[], stake: number, payoutPct: number): number {
  return round2(trades.reduce((sum, x) => sum + (x.res === "win" ? (stake * payoutPct) / 100 : x.res === "loss" ? -stake : 0), 0));
}

export function riskStatus(pnl: number, balance: number, goalPct: number, stopPct: number): RiskStatus {
  if (!(balance > 0)) return "ok";
  if (goalPct > 0 && pnl >= (balance * goalPct) / 100) return "meta";
  if (stopPct > 0 && pnl <= -(balance * stopPct) / 100) return "limite";
  return "ok";
}

export function todayTrades<T extends Trade>(trades: T[], now: number): T[] {
  const day = new Date(now).toDateString();
  return trades.filter((x) => new Date(x.t).toDateString() === day);
}

/** Streak is signed: positive = wins in a row, negative = losses in a row, counted from the newest marked trade. */
export function sessionStats(trades: Trade[]) {
  const marked = [...trades].filter((x) => x.res).sort((a, b) => b.t - a.t);
  const wins = marked.filter((x) => x.res === "win").length, losses = marked.length - wins;
  let streak = 0;
  for (const x of marked) { if (x.res !== marked[0]?.res) break; streak += x.res === "win" ? 1 : -1; }
  const byHour = new Map<number, number>();
  for (const x of marked) if (x.res === "win") { const h = new Date(x.t).getHours(); byHour.set(h, (byHour.get(h) ?? 0) + 1); }
  let bestHour: number | null = null, best = 0;
  for (const [h, n] of byHour) if (n > best) { best = n; bestHour = h; }
  return { wins, losses, winrate: marked.length ? Math.round((wins / marked.length) * 100) : 0, streak, bestHour };
}
