import { describe, expect, it } from "vitest";
import { riskStatus, sessionPnl, sessionStats, stakeFor, todayTrades } from "@/lib/risk";

const at = (h: number, res?: "win" | "loss") => ({ t: new Date(2026, 11, 17, h, 5).getTime(), ...(res ? { res } : {}) });

describe("gestión de capital", () => {
  it("sugiere el porcentaje del saldo por operación", () => { expect(stakeFor(10000, 2)).toBe(200); expect(stakeFor(0, 2)).toBe(0); });
  it("suma el pago en ganadas, resta el monto en perdidas e ignora las sin marcar", () => expect(sessionPnl([at(9, "win"), at(10, "win"), at(11, "loss"), at(12)], 200, 80)).toBe(120));
  it("avisa al llegar a la meta diaria", () => expect(riskStatus(1000, 10000, 10, 6)).toBe("meta"));
  it("avisa al tocar el límite de pérdida", () => expect(riskStatus(-600, 10000, 10, 6)).toBe("limite"));
  it("no avisa entre la meta y el límite ni sin saldo cargado", () => { expect(riskStatus(999, 10000, 10, 6)).toBe("ok"); expect(riskStatus(-599, 10000, 10, 6)).toBe("ok"); expect(riskStatus(5000, 0, 10, 6)).toBe("ok"); });
  it("calcula aciertos, racha actual y mejor horario", () => expect(sessionStats([at(9, "loss"), at(10, "win"), at(10, "win"), at(11, "win"), at(12)])).toEqual({ wins: 3, losses: 1, winrate: 75, streak: 3, bestHour: 10 }));
  it("cuenta una racha perdedora en negativo", () => expect(sessionStats([at(9, "win"), at(10, "loss"), at(11, "loss")]).streak).toBe(-2));
  it("solo toma las operaciones del día", () => expect(todayTrades([at(9, "win"), { t: new Date(2026, 11, 16, 23).getTime() }], new Date(2026, 11, 17, 15).getTime())).toHaveLength(1));
});
