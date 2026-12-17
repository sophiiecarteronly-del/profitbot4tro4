import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { analyze, finalDecision, advanceEntry, emptyEntry, ENTRY_THRESHOLD, type Analysis, type Direction } from "@/lib/engine";
import { chartFingerprint, finishObservation, sessionAllows, type Observation, type Sample, type TradingSession } from "@/lib/trading-session";
import { analyzeLiquidity, type LiquidityReading } from "@/lib/liquidity";
import { ema, type Candle } from "@/lib/indicators";
import { askGemini, type AiResult } from "@/lib/gemini";
import { playSignal, playTick, speak } from "@/lib/sound";
import { riskStatus, sessionPnl, sessionStats, stakeFor, todayTrades } from "@/lib/risk";
import { explainSignal } from "@/lib/explain.functions";
import { useServerFn } from "@tanstack/react-start";
import { cropFromBox, DEFAULT_CROP, grabFrame, readCandles, type Crop } from "@/lib/screenReader";

const EXP = { "1m": 1, "3m": 3, "5m": 5 } as const;
type Exp = keyof typeof EXP;
type Tab = "senal" | "grafico" | "ia" | "hist" | "config" | "liquidez";
const TABS: [Tab, string][] = [["senal", "Señal"], ["grafico", "Análisis"], ["ia", "IA"], ["liquidez", "Liquidez"], ["hist", "Historial"], ["config", "Config"]];
const money = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("es-AR", { maximumFractionDigits: 2 })}`;
type Hist = { t: number; pair: string; exp: Exp; dir: Direction; conf: number; price: number; res?: "win" | "loss"; snap?: Snap };
type Snap = { candles: Candle[]; img?: string | undefined; checks: string[] };

let captureCanvas: HTMLCanvasElement | undefined;
function snapImage(v: HTMLVideoElement | null, w = 640, q = 0.6): string | undefined {
  if (!v?.videoWidth) return undefined;
  const cv = (captureCanvas ??= document.createElement("canvas")); const s = Math.min(1, w / v.videoWidth); cv.width = v.videoWidth * s; cv.height = v.videoHeight * s;
  cv.getContext("2d")!.drawImage(v, 0, 0, cv.width, cv.height); return cv.toDataURL("image/jpeg", q).split(",")[1];
}

/** Shows the real shared Binomo screen and the area the reader uses. */
function LiveView({ video, crop, on, onCrop }: { video: React.RefObject<HTMLVideoElement | null>; crop: Crop; on: boolean; onCrop?: (c: Crop) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const box = useRef<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const redraw = useRef(() => {});
  const at = (e: React.PointerEvent<HTMLCanvasElement>) => { const r = e.currentTarget.getBoundingClientRect(); return { x: ((e.clientX - r.left) / r.width) * 100, y: ((e.clientY - r.top) / r.height) * 100 }; };
  useEffect(() => {
    if (!on) return;
    const draw = () => { const v = video.current, cv = ref.current; if (!v?.videoWidth || !cv) return;
      const width = Math.round(cv.clientWidth * Math.min(2, window.devicePixelRatio || 1)); const height = Math.round((width * v.videoHeight) / v.videoWidth); if (cv.width !== width || cv.height !== height) { cv.width = width; cv.height = height; } const g = cv.getContext("2d")!;
      g.drawImage(v, 0, 0, cv.width, cv.height); g.strokeStyle = "#fc3"; g.lineWidth = 3; g.setLineDash([8, 5]);
      const c = (box.current && cropFromBox(box.current)) || crop;
      g.strokeRect((cv.width * c.left) / 100, (cv.height * c.top) / 100, cv.width * (1 - (c.left + c.right) / 100), cv.height * (1 - (c.top + c.bottom) / 100)); };
    redraw.current = draw; draw(); const id = setInterval(draw, 1000); return () => clearInterval(id);
  }, [on, crop, video]);
  if (!on) return null;
  if (!onCrop) return <canvas ref={ref} className="pb-live" title="Tu pantalla de Binomo en vivo. El recuadro dorado es lo que lee el bot." />;
  return <canvas ref={ref} className="pb-live pb-calib" aria-label="Calibrador: arrastrá para marcar el área de velas" title="Arrastrá con el mouse sobre las velas para marcar lo que lee el bot."
    onPointerDown={(e) => { const p = at(e); box.current = { x0: p.x, y0: p.y, x1: p.x, y1: p.y }; e.currentTarget.setPointerCapture(e.pointerId); }}
    onPointerMove={(e) => { if (!box.current) return; const p = at(e); box.current = { ...box.current, x1: p.x, y1: p.y }; redraw.current(); }}
    onPointerUp={() => { const b = box.current; box.current = null; const next = b && cropFromBox(b); if (next) onCrop(next); else redraw.current(); }} />;
}
type Cfg = { keys: string[]; active: number; model: string; useAi: boolean; sound: boolean; voice: boolean; candleBeep: boolean; threshold: number; crop: Crop; platform: "Binomo" | "Stockity"; balance: number; riskPct: number; goalPct: number; stopPct: number; payout: number };
const DEF: Cfg = { keys: [], active: 0, model: "gemini-2.5-flash", useAi: true, sound: true, voice: true, candleBeep: true, threshold: ENTRY_THRESHOLD, crop: DEFAULT_CROP, platform: "Binomo", balance: 0, riskPct: 2, goalPct: 10, stopPct: 6, payout: 80 };

function useLocal<T>(key: string, init: T) {
  const [v, setV] = useState<T>(init);
  useEffect(() => { try { const s = localStorage.getItem(key); if (s) setV({ ...init, ...JSON.parse(s) } as T); } catch { /* ignore */ } }, []); // eslint-disable-line
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (pending.current) clearTimeout(pending.current); }, []);
  const set = useCallback((n: T) => {
    setV(n);
    if (pending.current) clearTimeout(pending.current);
    // Captures stay in bounded React memory; never serialize images on the reading path.
    pending.current = setTimeout(() => { try { localStorage.setItem(key, JSON.stringify(n, (k, value) => k === "img" ? undefined : value)); } catch { /* keep working when storage is full */ } }, 250);
  }, [key]);
  return [v, set] as const;
}

const Chart = memo(function Chart({ candles, a, liquidity }: { candles: Candle[]; a: Analysis | null; liquidity?: LiquidityReading }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current; if (!cv || candles.length < 2) return;
    const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    const g = cv.getContext("2d")!; g.scale(dpr, dpr); g.clearRect(0, 0, W, H);
    const view = candles.slice(-60), proj = 8, padR = 44;
    const vals = view.flatMap((c) => [c.h, c.l]).concat(a ? [a.target] : []);
    const max = Math.max(...vals), min = Math.min(...vals), span = max - min || 1;
    const cw = (W - padR) / (view.length + proj);
    const y = (p: number) => 6 + (1 - (p - min) / span) * (H - 14);
    const css = getComputedStyle(cv);
    const up = css.getPropertyValue("--bull").trim() || "#2f6", dn = css.getPropertyValue("--bear").trim() || "#f45", gold = css.getPropertyValue("--gold").trim() || "#fc3";
    g.strokeStyle = "rgba(255,255,255,.05)";
    for (let k = 0; k < 5; k++) { const yy = 6 + (k * (H - 14)) / 4; g.beginPath(); g.moveTo(0, yy); g.lineTo(W - padR, yy); g.stroke(); g.fillStyle = "rgba(255,255,255,.4)"; g.font = "9px Rajdhani";  }
    view.forEach((c, i) => {
      const x = i * cw + cw / 2, col = c.c >= c.o ? up : dn;
      g.strokeStyle = col; g.fillStyle = col; g.beginPath(); g.moveTo(x, y(c.h)); g.lineTo(x, y(c.l)); g.stroke();
      g.fillRect(x - cw * 0.35, Math.min(y(c.o), y(c.c)), cw * 0.7, Math.max(1, Math.abs(y(c.o) - y(c.c))));
    });
    if (liquidity) {
      for (const zone of liquidity.zones) {
        const start = Math.max(0, zone.index - Math.max(0, candles.length - 60));
        const color = zone.kind === "IFVG" ? gold : zone.direction === "COMPRA" ? up : dn;
        g.fillStyle = color; g.globalAlpha = 0.15;
        g.fillRect(start * cw, y(zone.high), (view.length + proj - start) * cw, Math.max(2, y(zone.low) - y(zone.high)));
        g.globalAlpha = 1; g.font = "bold 9px Rajdhani"; g.fillText(zone.kind, start * cw + 2, Math.max(10, y(zone.high) - 2));
      }
    }
    const closes = candles.map((c) => c.c);
    ([[9, gold], [21, "rgba(120,200,255,.8)"]] as const).forEach(([p, col]) => {
      const e = ema(closes, p).slice(-60); g.strokeStyle = col; g.lineWidth = 1; g.beginPath();
      e.forEach((v, i) => (i ? g.lineTo(i * cw + cw / 2, y(v)) : g.moveTo(cw / 2, y(v)))); g.stroke();
    });
    if (a) {
      g.setLineDash([3, 3]);
      g.font = "bold 9px Rajdhani, sans-serif";
      ([[a.resistance, dn, "RESISTENCIA"], [a.support, up, "SOPORTE"]] as const).forEach(([lv, col, t]) => { if (lv == null) return; const band = a.atr * 0.25; g.globalAlpha = 0.1; g.fillStyle = col; g.fillRect(0, y(lv + band), W - padR, Math.max(2, y(lv - band) - y(lv + band))); g.globalAlpha = 1; g.strokeStyle = col; g.beginPath(); g.moveTo(0, y(lv)); g.lineTo(W - padR, y(lv)); g.stroke(); g.fillStyle = col; g.fillText(t, 3, y(lv) - 3); });
      g.strokeStyle = gold; g.globalAlpha = 0.6; g.beginPath(); g.moveTo(0, y(a.price)); g.lineTo(W, y(a.price)); g.stroke(); g.globalAlpha = 1;
      g.fillStyle = gold; g.fillRect(W - padR + 2, y(a.price) - 7, padR - 3, 14); g.fillStyle = "#111"; g.fillText("AHORA", W - padR + 6, y(a.price) + 3);
      const xNow = (view.length - 0.5) * cw; g.strokeStyle = "rgba(255,255,255,.18)"; g.beginPath(); g.moveTo(xNow, 0); g.lineTo(xNow, H); g.stroke();
      g.fillStyle = "rgba(255,255,255,.55)"; g.fillText("VENCE", xNow + proj * cw - 26, 10);
      const x0 = (view.length - 0.5) * cw, x1 = x0 + proj * cw, col = a.bias === "COMPRA" ? up : a.bias === "VENTA" ? dn : gold;
      g.strokeStyle = col; g.lineWidth = 1.5; g.beginPath(); g.moveTo(x0, y(a.price)); g.lineTo(x1, y(a.target)); g.stroke(); g.setLineDash([]);
      g.globalAlpha = 0.15; g.fillStyle = col; g.fillRect(x0, y(a.target + a.atr) , x1 - x0, y(a.target - a.atr) - y(a.target + a.atr)); g.globalAlpha = 1;
      g.beginPath(); g.arc(x1, y(a.target), 3, 0, 7); g.fill();
      g.fillStyle = col; g.fillText(a.bias === "COMPRA" ? "▲" : a.bias === "VENTA" ? "▼" : "•", x1 + 4, y(a.target) + 3);
      g.beginPath(); g.arc(x0, y(a.price), 3.5, 0, 7); g.fillStyle = gold; g.fill();
    }
  }, [candles, a, liquidity]);
  return <canvas ref={ref} className="pb-chart" aria-label={liquidity ? "Velas cerradas y zonas de liquidez" : "Velas leídas del gráfico compartido"} />;
});

export function ProfitBot() {
  const [cfg, setCfg] = useLocal<Cfg>("pb-cfg", DEF);
  const [hist, setHist] = useLocal<{ items: Hist[] }>("pb-hist", { items: [] });
  const [tab, setTab] = useState<Tab>("senal");
  const plat = cfg.platform === "Stockity" ? "Stockity" : "Binomo";
  const pair = "Crypto IDX";
  const [frames, setFrames] = useState(0);
  const [runId, setRunId] = useState(0);
  const [exp, setExp] = useState<Exp>("1m");
  const [candles, setCandles] = useState<Candle[]>([]);
  const [eng, setEng] = useState<Analysis | null>(null);
  const closedCandles = useMemo(() => candles.slice(0, -1), [candles]);
  const liquidity = useMemo(() => analyzeLiquidity(closedCandles), [closedCandles]);
  const [ai, setAi] = useState<AiResult | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [err, setErr] = useState("");
  const [explain, setExplain] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [keyDraft, setKeyDraft] = useState("");
  const [pip, setPip] = useState<Window | null>(null);
  const [pos, setPos] = useState({ x: 24, y: 24 });
  const video = useRef<HTMLVideoElement>(null);
  const lastAlert = useRef<string>("");
  const [review, setReview] = useState<"need5" | "read5" | "need15" | "read15" | "need1" | "live">("need5");
  const [five, setFive] = useState<Observation | null>(null);
  const [fifteen, setFifteen] = useState<Observation | null>(null);
  const [session, setSession] = useState<TradingSession | null>(null);
  const [showContext, setShowContext] = useState(false);
  const [observedSeconds, setObservedSeconds] = useState(0);
  const samples = useRef<Sample[]>([]);
  const lastRead = useRef(0);
  const lastAttempt = useRef(0);
  const renderedFingerprint = useRef("");
  const cachedAnalysis = useRef<{ signature: string; analysis: Analysis | null } | null>(null);
  const fingerprint = useRef("");
  const mediaStream = useRef<MediaStream | null>(null);
  const request = useRef<AbortController | null>(null);
  const lastRequest = useRef(0);
  const [aiEvidence, setAiEvidence] = useState<{ fingerprint: string; at: number } | null>(null);
  const tickRef = useRef<() => void>(() => {});
  const explainFn = useServerFn(explainSignal);
  const [why, setWhy] = useState<{ h: Hist; text: string; busy: boolean; error?: string } | null>(null);

  async function askWhy(h: Hist) {
    const snap: Snap = h.snap ?? { candles, img: snapImage(video.current), checks: eng?.checks.map((c) => `${c.name}: ${c.detail}`) ?? [] };
    const item = { ...h, snap };
    setWhy({ h: item, text: "", busy: true });
    try {
      const r = await explainFn({ data: { dir: h.dir, conf: h.conf, exp: h.exp, res: h.res, checks: snap.checks, candles: snap.candles.slice(-60).map(({ o, h: hi, l, c }) => ({ o, h: hi, l, c })), image: snap.img } });
      setWhy({ h: item, text: r.text, busy: false, ...(r.error ? { error: r.error } : {}) });
    } catch { setWhy({ h: item, text: "", busy: false, error: "No se pudo generar la explicación." }); }
  }

  const [lock, setLock] = useState({ ...emptyEntry(), confidence: 0 });
  const [now, setNow] = useState(0);
  useEffect(() => { setNow(Date.now()); const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);
  useEffect(() => () => { mediaStream.current?.getTracks().forEach((track) => track.stop()); request.current?.abort(); }, []);
  const aiFresh = !!aiEvidence && aiEvidence.fingerprint === fingerprint.current && now - aiEvidence.at <= 20000;
  const validAi = aiFresh && ai ? ai : { direction: "ESPERAR" as Direction, confidence: 0 };
  const engineDecision = finalDecision(eng, cfg.useAi ? validAi : null, cfg.threshold);
  const contextReady = review === "live" && sessionAllows(session, engineDecision, now, plat);
  const rawDecision = sharing && now - lastRead.current <= 4000 && contextReady ? engineDecision : "ESPERAR";
  useEffect(() => {
    setLock((previous) => {
      const next = advanceEntry(previous, rawDecision, Date.now(), EXP[exp]);
      return { ...next, confidence: next.until !== previous.until ? Math.min(eng?.confidence ?? 0, cfg.useAi ? validAi.confidence : 100) : previous.confidence };
    });
  }, [frames]); // eslint-disable-line
  const decision: Direction = sharing && review === "live" && session && now < session.until && now < lock.until ? lock.dir : "ESPERAR";
  const lockLeft = decision !== "ESPERAR" ? Math.max(0, Math.ceil((lock.until - now) / 1000)) : 0;

  useEffect(() => {
    if (review === "live" && session && now >= session.until) {
      request.current?.abort(); setAi(null); setAiEvidence(null); setReview("need5"); setSession(null); setLock({ ...emptyEntry(), confidence: 0 });
    }
  }, [now, review, session]);
  useEffect(() => {
    request.current?.abort(); request.current = null; setAiBusy(false); setAi(null); setAiEvidence(null); lastRequest.current = 0;
    setLock((old) => ({ ...old, candidate: "ESPERAR", readings: 0, since: 0 }));
    return () => { request.current?.abort(); };
  }, [cfg.useAi, cfg.keys, cfg.model, cfg.crop, cfg.threshold, exp, sharing, plat, review, runId]);
  useEffect(() => {
    if (video.current && mediaStream.current) { video.current.srcObject = mediaStream.current; void video.current.play().catch(() => {}); }
  }, [pip]);
  useEffect(() => {
    setSession(null); setFive(null); setFifteen(null); setReview("need5"); samples.current = []; setObservedSeconds(0);
  }, [plat, cfg.crop, sharing]);

  // Reads the real Binomo chart from the shared screen every 2 s.
  useEffect(() => {
    if (!sharing) { setCandles([]); setEng(null); return; }
    const tick = () => {
      const at = Date.now();
      if (at - lastAttempt.current < 1800) return;
      lastAttempt.current = at;
      const v = video.current; if (!v) return;
      if (v.paused || v.readyState < 2 || !(v.srcObject as MediaStream | null)?.active) { setErr(`La pantalla de ${plat} se cortó. Tocá Reiniciar o volvé a conectar.`); setEng(null); samples.current = []; setObservedSeconds(0); return; }
      const f = grabFrame(v, cfg.crop ?? DEFAULT_CROP); if (!f) return;
      const c = readCandles(f);
      const closed = c.slice(0, -1);
      if (closed.length < 40) { setErr(`Leo ${closed.length} velas cerradas: alejá el zoom del gráfico de ${plat} o ajustá el recorte en Config (mínimo 40).`); setCandles(c); setEng(null); samples.current = []; setObservedSeconds(0); setLock((old) => ({ ...old, candidate: "ESPERAR", readings: 0, since: 0 })); return; }
      const signature = chartFingerprint(c);
      const cacheKey = `${signature}|${exp}|${cfg.threshold}`;
      const analysis = cachedAnalysis.current?.signature === cacheKey ? cachedAnalysis.current.analysis : analyze(closed, EXP[exp], Math.max(90, cfg.threshold));
      cachedAnalysis.current = { signature: cacheKey, analysis };
      fingerprint.current = signature;
      lastRead.current = at;
      const fullSignature = c.map(({ o, h, l, c: close }) => `${o}/${h}/${l}/${close}`).join(";");
      setErr("");
      if (fullSignature !== renderedFingerprint.current) { renderedFingerprint.current = fullSignature; setCandles(c); }
      setEng(analysis); setFrames((n) => n + 1);
      if ((review === "read5" || review === "read15") && analysis) {
        const previous = samples.current.at(-1);
        if (previous && at - previous.at > 4000) samples.current = [];
        samples.current = [...samples.current, { at, candles: closed, analysis }].slice(-20);
        setObservedSeconds(Math.min(30, Math.floor((at - (samples.current[0]?.at ?? at)) / 1000)));
        const observation = finishObservation(review === "read5" ? 5 : 15, samples.current, at);
        if (observation) {
          if (review === "read5") { setFive(observation); setReview("need15"); }
          else { setFifteen(observation); setReview("need1"); }
          samples.current = []; setObservedSeconds(0);
        }
      }
    };
    tickRef.current = tick; tick();
    const id = setInterval(tick, 2000);
    return () => { clearInterval(id); tickRef.current = () => {}; };
  }, [sharing, exp, cfg.threshold, cfg.crop, runId, plat, review]); // eslint-disable-line

  const runAi = useCallback(async () => {
    if (!cfg.useAi || !cfg.keys.length || request.current || !sharing || !eng || review !== "live" || !sessionAllows(session, eng.direction, Date.now(), plat)) return;
    const signature = fingerprint.current;
    const controller = new AbortController(); request.current = controller; lastRequest.current = Date.now();
    setAiBusy(true); setAi(null); setAiEvidence(null);
    const guard = setTimeout(() => controller.abort(), 20000);
    try {
      const img = snapImage(video.current, 1280, 0.7) ?? null;
      const r = await askGemini(cfg.keys, cfg.active, cfg.model, `${pair} (${plat})`, `${EXP[exp]} minuto(s)`, eng, img, { signal: controller.signal, context: `${session?.five.summary}\n${session?.fifteen.summary}` });
      if (!controller.signal.aborted && signature === fingerprint.current) {
        setAi(r); setAiEvidence({ fingerprint: signature, at: Date.now() });
        if (r.keyIndex !== cfg.active) setCfg({ ...cfg, active: r.keyIndex });
      }
    } catch (e) { if (!controller.signal.aborted) setErr(e instanceof Error ? e.message : "Error IA"); }
    finally { clearTimeout(guard); if (request.current === controller) { request.current = null; setAiBusy(false); } }
  }, [cfg, sharing, pair, plat, exp, eng, review, session, setCfg]);

  // A response belongs to one closed-candle snapshot, never to a later/opposite setup.
  useEffect(() => {
    if (cfg.useAi && eng && eng.direction !== "ESPERAR" && !aiFresh && Date.now() - lastRequest.current >= 10000 && Date.now() >= lock.until) void runAi();
  }, [frames]); // eslint-disable-line

  useEffect(() => {
    if (decision === "ESPERAR" || !eng) return;
    const key = `${decision}-${lock.until}`;
    if (lastAlert.current === key) return; lastAlert.current = key;
    if (cfg.sound) { playSignal(decision); if (cfg.voice) speak(decision === "COMPRA" ? "Compra confirmada" : "Venta confirmada"); }
    setHist({ items: [{ t: Date.now(), pair, exp, dir: decision, conf: lock.confidence, price: eng.price, snap: { candles: candles.slice(-60), img: snapImage(video.current, 480, 0.5), checks: eng.checks.map((c) => `${c.name}: ${c.detail}`) } }, ...hist.items.map((h, k) => (k >= 9 && h.snap?.img ? { ...h, snap: { candles: h.snap.candles, checks: h.snap.checks } } : h))].slice(0, 40) });
  }, [decision, lock.until]); // eslint-disable-line

  async function share() {
    if (sharing) { mediaStream.current?.getTracks().forEach((t) => t.stop()); mediaStream.current = null; setSharing(false); return; }
    try { const s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 1 } }); mediaStream.current = s; if (video.current) { video.current.srcObject = s; await video.current.play(); } s.getVideoTracks()[0]!.onended = () => setSharing(false); setSharing(true); } catch { /* cancelled */ }
  }

  function analyzeNow() { tickRef.current(); if (cfg.useAi && cfg.keys.length) void runAi(); }
  function confirmTimeframe() {
    request.current?.abort(); setAi(null); setAiEvidence(null); setLock({ ...emptyEntry(), confidence: 0 }); samples.current = []; lastRead.current = 0; lastAttempt.current = 0; setObservedSeconds(0);
    if (review === "need5") { setFive(null); setFifteen(null); setReview("read5"); }
    else if (review === "need15") setReview("read15");
    else if (review === "need1" && five && fifteen) {
      const at = Date.now(); setSession({ five, fifteen, startedAt: at, until: at + 30 * 60000, platform: plat }); setReview("live");
    }
  }
  function restart(clearMemory: boolean) {
    setAi(null); setAiBusy(false); setEng(null); setCandles([]); setErr(""); setFrames(0); lastAlert.current = ""; request.current?.abort(); request.current = null; setAiEvidence(null); lastRead.current = 0; lastAttempt.current = 0; renderedFingerprint.current = ""; cachedAnalysis.current = null; setLock({ ...emptyEntry(), confidence: 0 }); samples.current = []; setObservedSeconds(0);
    if (review === "read5") setReview("need5"); if (review === "read15") setReview("need15");
    if (clearMemory) { setHist({ items: [] }); setWhy(null); setSession(null); setFive(null); setFifteen(null); setReview("need5"); }
    else setHist({ items: hist.items.map(({ snap, ...h }) => (snap ? { ...h, snap: { candles: snap.candles.slice(-40), checks: snap.checks } } : h)).slice(0, 20) });
    setRunId((n) => n + 1);
  }

  function exportCsv() {
    const rows = [["fecha", "hora", "par", "vencimiento", "direccion", "confluencia", "resultado"], ...hist.items.map((h) => [new Date(h.t).toLocaleDateString("es-AR"), new Date(h.t).toLocaleTimeString("es-AR"), h.pair, h.exp, h.dir, `${h.conf}%`, h.res === "win" ? "ganada" : h.res === "loss" ? "perdida" : "sin marcar"])];
    const url = URL.createObjectURL(new Blob(["\ufeff" + rows.map((r) => r.join(";")).join("\n")], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = `profitbot-${new Date().toISOString().slice(0, 10)}.csv`; link.click(); URL.revokeObjectURL(url);
  }

  // Keyboard shortcuts, also inside the floating window; typing in a field never triggers them.
  const hotkeys = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    hotkeys.current = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || (e.target as HTMLElement | null)?.closest?.("input,textarea,select")) return;
      const k = e.key.toLowerCase(), panel = TABS[Number(k) - 1];
      if (k === " ") { e.preventDefault(); if (sharing && !aiBusy) analyzeNow(); }
      else if (panel) setTab(panel[0]);
      else if (k === "m") setCfg({ ...cfg, sound: !cfg.sound });
      else if (k === "r") restart(false);
    };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => hotkeys.current(e), targets = pip ? [window, pip] : [window];
    targets.forEach((t) => t.addEventListener("keydown", onKey));
    return () => targets.forEach((t) => t.removeEventListener("keydown", onKey));
  }, [pip]);

  // Candle close by the device clock: Binomo/Stockity 1m candles close on the minute.
  const candleLeft = now ? 60 - new Date(now).getSeconds() : 60;
  const lastTick = useRef(0);
  useEffect(() => {
    const minute = Math.floor(now / 60000);
    if (cfg.sound && cfg.candleBeep && sharing && review === "live" && candleLeft <= 5 && lastTick.current !== minute) { lastTick.current = minute; playTick(); }
  }, [now]); // eslint-disable-line

  async function openPip() {
    const dpip = (window as unknown as { documentPictureInPicture?: { requestWindow: (o: object) => Promise<Window> } }).documentPictureInPicture;
    if (!dpip) { setErr("Tu navegador no soporta ventana siempre visible (usá Chrome o Edge)"); return; }
    const w = await dpip.requestWindow({ width: 378, height: 567 });
    document.querySelectorAll("link[rel=stylesheet],style").forEach((n) => w.document.head.appendChild(n.cloneNode(true)));
    w.document.body.className = "pb-pip-body";
    w.addEventListener("pagehide", () => setPip(null));
    setPip(w);
  }

  function drag(e: React.PointerEvent) {
    if (pip || (e.target as HTMLElement).closest("button")) return;
    const sx = e.clientX - pos.x, sy = e.clientY - pos.y;
    const mv = (ev: PointerEvent) => setPos({ x: Math.max(0, ev.clientX - sx), y: Math.max(0, ev.clientY - sy) });
    const upH = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", upH); };
    window.addEventListener("pointermove", mv); window.addEventListener("pointerup", upH);
  }

  const wins = hist.items.filter((h) => h.res === "win").length, losses = hist.items.filter((h) => h.res === "loss").length;
  const shownConf = decision !== "ESPERAR" ? lock.confidence : eng ? (cfg.useAi ? Math.min(eng.confidence, validAi.confidence) : eng.confidence) : 0;
  const today = todayTrades(hist.items, now), stats = sessionStats(today);
  const stake = stakeFor(cfg.balance, cfg.riskPct), pnl = sessionPnl(today, stake, cfg.payout), risk = riskStatus(pnl, cfg.balance, cfg.goalPct, cfg.stopPct);
  const blocks = eng?.checks.filter((c) => c.name === "Bloqueo").map((c) => c.detail) ?? [];
  const dirCls = decision === "COMPRA" ? "bull" : decision === "VENTA" ? "bear" : "wait";

  const win = (
    <div className={`pb-win ${pip ? "in-pip" : ""}`} style={pip ? undefined : { left: pos.x, top: pos.y }}>
      <video ref={video} muted playsInline hidden />
      <header className="pb-head" onPointerDown={drag}>
        <span className="pb-logo">PROFITBOT <b>4.0</b></span>
        <span className={`pb-dot ${err || !sharing ? "off" : ""}`} title={err || (sharing ? "En vivo" : "Sin pantalla conectada")} />
        <button className="pb-ico" onClick={() => restart(false)} title="Reiniciar el bot" aria-label="Reiniciar el bot">⟳</button>
        <button className="pb-ico" onClick={pip ? () => pip.close() : openPip} title="Ventana siempre visible" aria-label="Ventana siempre visible">{pip ? "⤡" : "⧉"}</button>
      </header>
      <div className="pb-bar">
        <button className="pb-chip" title="Cambiar plataforma" disabled={sharing} onClick={() => setCfg({ ...cfg, platform: plat === "Binomo" ? "Stockity" : "Binomo" })}>{plat}</button>
        <button className={`pb-chip live ${sharing ? "on" : ""}`} onClick={share}>{sharing ? `● ${plat} en vivo` : `◉ Conectar ${plat}`}</button>
        {(Object.keys(EXP) as Exp[]).map((k) => <button key={k} className={`pb-chip ${exp === k ? "on" : ""}`} onClick={() => setExp(k)}>{k}</button>)}
      </div>

      <main className="pb-body">
        {risk !== "ok" && <div className={`pb-card ${risk === "meta" ? "bull" : "bear"}`} role="alert"><b>{risk === "meta" ? "Meta diaria alcanzada" : "Límite de pérdida alcanzado"} · {money(pnl)}</b><p>{risk === "meta" ? "Llegaste a tu meta de hoy: conviene cerrar la sesión y proteger la ganancia." : "Tocaste tu límite de hoy: conviene cerrar la sesión y no intentar recuperar."}</p></div>}
        <section className="pb-card wait" aria-label="Revisión de temporalidades">
          <b>{review === "live" ? `Sesión 1m · ${Math.max(0, Math.ceil(((session?.until ?? now) - now) / 60000))} min restantes` : review === "need5" ? "Revisión: cambiá el gráfico a velas de 5 minutos" : review === "need15" ? "Ahora cambiá a velas de 15 minutos" : review === "need1" ? "Volvé al gráfico con velas de 1 minuto" : `Observando velas de ${review === "read5" ? 5 : 15}m · ${observedSeconds}/30s`}</b>
          {review !== "live" && <p>Crypto IDX en {plat}. Entradas pausadas. El cambio se hace en la plataforma; el bot no puede verificar la temporalidad automáticamente.</p>}
          {(review === "need5" || review === "need15" || review === "need1") && <button className="pb-btn wide" disabled={!sharing} onClick={confirmTimeframe}>{review === "need1" ? "OK, ya volví a 1m · iniciar sesión" : `OK, ya puse velas de ${review === "need5" ? 5 : 15}m`}</button>}
          {(review === "read5" || review === "read15") && <><p role="status">{eng ? `${eng.regime} · sesgo ${eng.bias} · ${eng.confidence}% de confluencia. ${eng.checks.filter((c) => c.name === "Bloqueo").map((c) => c.detail).join(". ")}` : "Esperando al menos 40 velas cerradas legibles…"}</p><Chart candles={closedCandles} a={eng} /><button className="pb-btn ghost" onClick={() => { samples.current = []; setObservedSeconds(0); setReview(review === "read5" ? "need5" : "need15"); }}>Volver a confirmar temporalidad</button></>}
          {five && <p>Guardado 5m: {five.analysis.bias} · {five.readings} lecturas</p>}
          {fifteen && <p>Guardado 15m: {fifteen.analysis.bias} · {fifteen.readings} lecturas</p>}
          {(five || fifteen) && <button className="pb-btn ghost" onClick={() => setShowContext(true)}>Ver contexto guardado</button>}
          {review === "live" && <p>{cfg.useAi && !cfg.keys.length ? "Falta tu clave de Google: no se habilitan entradas con IA." : !contextReady ? "ESPERAR: las temporalidades mayores y el motor deben coincidir." : "Filtro selectivo: 90% mínimo, velas cerradas y confirmación estable de 10s."} Contexto solo de esta sesión abierta; se pierde al recargar.</p>}
        </section>
        {tab === "senal" && <>
          {!sharing && <div className="pb-card wait"><b>Conectá la pantalla de {plat}</b><p>Elegí Binomo o Stockity arriba, tocá "Conectar" y elegí la pestaña donde tenés abierto Crypto IDX. El bot lee las velas reales de tu gráfico.</p></div>}
          <LiveView video={video} crop={cfg.crop ?? DEFAULT_CROP} on={sharing} />
          {sharing && <p className="pb-note">Arriba: tu pantalla real de {plat}. Si no es Crypto IDX, tocá "● {plat} en vivo" y elegí la pestaña correcta. Abajo: las velas que leyó el bot.</p>}
          <Chart candles={candles} a={eng} />
          <div className={`pb-signal ${dirCls}`}>
            <div>
              <small>SEÑAL {cfg.useAi ? "MOTOR + IA" : "MOTOR"}</small>
              <strong>{decision === "COMPRA" ? "▲ COMPRA" : decision === "VENTA" ? "▼ VENTA" : "ESPERAR"}</strong>
              {lockLeft > 0 && <small>Señal fija · vence en {Math.floor(lockLeft / 60)}:{String(lockLeft % 60).padStart(2, "0")}</small>}
              <small>Sesgo: {eng?.bias ?? "—"} · {eng?.regime ?? "cargando"}</small>
            </div>
            <div className="pb-ring" style={{ ["--p" as string]: shownConf }}><span>{shownConf}%</span></div>
          </div>
          {blocks.length > 0 && <p className="pb-note pb-warn" role="status">Entradas frenadas: {blocks.join(" · ")}</p>}
          <div className="pb-stats"><span className={candleLeft <= 5 ? "hot" : ""}>Cierre vela 1m<b>{candleLeft}s</b></span><span>Monto sugerido<b>{stake ? money(stake) : "—"}</b></span><span>Resultado hoy<b>{money(pnl)}</b></span></div>
          <p className="pb-note">Confluencia, no probabilidad garantizada. Una entrada por vencimiento; pausa de 60s antes de otra.</p>
          <div className="pb-meter"><i style={{ width: `${shownConf}%` }} /><em style={{ left: `${cfg.threshold}%` }} /></div>
          <div className="pb-row">
            <button className="pb-btn ghost" onClick={() => setExplain(true)}>Consultar</button>
            <button className="pb-btn" disabled={!sharing || aiBusy} onClick={analyzeNow}>{aiBusy ? "Analizando…" : "⚡ Analizar ahora"}</button>
          </div>
          <div className="pb-row">
            <button className="pb-btn ghost" onClick={() => restart(false)} title="Limpia la memoria pesada y reinicia la lectura, sin perder tu historial">⟳ Reiniciar</button>
            <button className="pb-btn ghost" onClick={() => { if (confirm("¿Borrar todo el historial y la memoria del bot?")) restart(true); }}>🗑 Borrar memoria</button>
          </div>
          <div className="pb-stats"><span>Aciertos<b>{wins + losses ? Math.round((wins / (wins + losses)) * 100) : 0}%</b></span><span>Señales<b>{hist.items.length}</b></span><span>Velas leídas<b>{candles.length}</b></span><span>Lecturas<b>{frames}</b></span></div>
        </>}

        {tab === "grafico" && <>
          <Chart candles={candles} a={eng} />
          <ul className="pb-list">{eng?.checks.map((c, i) => <li key={i} className={c.vote === 1 ? "bull" : c.vote === -1 ? "bear" : "wait"}><b>{c.vote === 1 ? "▲" : c.vote === -1 ? "▼" : "•"} {c.name}</b><span>{c.detail}</span></li>)}</ul>
          <p className="pb-note">Línea punteada: movimiento proyectado al vencimiento y zona de ±1 ATR. S/R: soportes y resistencias detectados.</p>
        </>}

        {tab === "liquidez" && <section className="pb-liquidity" aria-label="Mesa de liquidez">
          <div className="pb-card wait"><small className="pb-eyebrow">PRICE ACTION · CRYPTO IDX</small><b>Mesa de liquidez</b><p>Solo informativa · no cambia las entradas ni el filtro del 90%.</p></div>
          <Chart candles={closedCandles} a={eng} liquidity={liquidity} />
          <p className="pb-note">Zonas en escala relativa de píxeles. OB: bloque candidato · FVG: desequilibrio · IFVG: gap invertido.</p>
          {!sharing || closedCandles.length < 40 ? <div className="pb-card wait"><b>Esperando el gráfico real</b><p>Conectá {plat} y ajustá el recorte hasta leer al menos 40 velas cerradas. No se usan precios externos.</p></div> : <>
            <ul className="pb-list">
              <li className="wait"><b>Toma de liquidez</b><span>{liquidity.sweep}</span></li>
              <li className="wait"><b>Desplazamiento / inyección de capital</b><span>{liquidity.displacement}</span></li>
              <li className="wait"><b>AMD · acumulación, manipulación, distribución</b><span>{liquidity.amd}</span></li>
              {(["OB", "FVG", "IFVG"] as const).map((kind) => <li key={kind} className="wait"><b>{kind === "OB" ? "Order blocks" : kind === "FVG" ? "Fair value gaps" : "Inverse fair value gaps"}</b><span>{liquidity.zones.filter((z) => z.kind === kind).length} zonas candidatas vigentes en las últimas 100 velas (máximo 12 zonas visibles).</span></li>)}
            </ul>
            <div className="pb-card wait"><b>Escenario a observar</b><p>{liquidity.scenario}</p></div>
          </>}
          <p className="pb-note">Interpretaciones orientativas de velas cerradas: no hay libro de órdenes, volumen negociado ni medición de dinero real. Un patrón aislado no garantiza un resultado.</p>
          <button className="pb-btn ghost wide" disabled={!sharing} onClick={() => tickRef.current()}>Actualizar lectura de liquidez</button>
        </section>}

        {tab === "ia" && <>
          <button className="pb-btn ghost wide" onClick={share}>{sharing ? `■ Dejar de compartir ${plat}` : `◉ Compartir pantalla de ${plat}`}</button>
          <p className="pb-note">{sharing ? `La IA mira tu gráfico real de ${plat} en cada análisis.` : "Sin compartir, la IA solo usa los datos del motor."}</p>
          {ai ? <div className={`pb-card ${ai.direction === "COMPRA" ? "bull" : ai.direction === "VENTA" ? "bear" : "wait"}`}><b>Gemini: {ai.direction} · {ai.confidence}%</b><p>{ai.reasoning}</p></div> : <p className="pb-note">{cfg.keys.length ? "La IA se consulta sola cuando el motor llega al 90%, o con el botón Analizar." : "Agregá tu clave de Google en Configuración."}</p>}
        </>}

        {tab === "hist" && <>
          <div className="pb-stats"><span>Aciertos hoy<b>{stats.winrate}%</b></span><span>Racha<b>{stats.streak > 0 ? `${stats.streak} ✓` : stats.streak < 0 ? `${-stats.streak} ✗` : "—"}</b></span><span>Mejor horario<b>{stats.bestHour == null ? "—" : `${stats.bestHour}:00`}</b></span><span>Ganadas<b>{stats.wins}</b></span><span>Perdidas<b>{stats.losses}</b></span><span>Resultado hoy<b>{money(pnl)}</b></span></div>
          <p className="pb-note">Marcá ✓ o ✗ en cada entrada para que cuente. {cfg.balance > 0 ? `Monto por operación ${money(stake)} con pago del ${cfg.payout}%.` : "Cargá tu saldo en Config para ver el resultado en plata."}</p>
          <div className="pb-row"><button className="pb-btn ghost" disabled={!hist.items.length} onClick={exportCsv}>⭳ Exportar historial</button><button className="pb-btn ghost" disabled={!hist.items.length} onClick={() => { if (confirm("¿Cerrar la jornada y vaciar el historial?")) setHist({ items: [] }); }}>Nueva jornada</button></div>
          <ul className="pb-list">{hist.items.length === 0 && <li className="wait"><span>Todavía no hubo entradas ≥ {cfg.threshold}%.</span></li>}
          {hist.items.map((h, i) => <li key={h.t} className={h.dir === "COMPRA" ? "bull" : "bear"}><b>{h.dir} {h.pair} {h.exp} · {h.conf}%</b><span>{new Date(h.t).toLocaleTimeString()}
            <button className={`pb-mini ${h.res === "win" ? "on" : ""}`} onClick={() => { const it = [...hist.items]; it[i] = { ...h, res: "win" }; setHist({ items: it }); }}>✓</button>
            <button className={`pb-mini ${h.res === "loss" ? "on" : ""}`} onClick={() => { const it = [...hist.items]; it[i] = { ...h, res: "loss" }; setHist({ items: it }); }}>✗</button>
            <button className="pb-mini" title="Explicar con IA" onClick={() => void askWhy(h)}>?</button></span></li>)}</ul>
        </>}

        {tab === "config" && <div className="pb-cfg">
          <label>Claves API de Google (Gemini)</label>
          {cfg.keys.map((k, i) => <div key={i} className="pb-key"><span className={i === cfg.active ? "on" : ""}>{i === cfg.active ? "● " : ""}Cuenta {i + 1} · …{k.slice(-4)}</span>
            <button className="pb-mini" onClick={() => setCfg({ ...cfg, active: i })}>Usar</button>
            <button className="pb-mini" onClick={() => setCfg({ ...cfg, keys: cfg.keys.filter((_, j) => j !== i), active: 0 })}>✗</button></div>)}
          <div className="pb-row"><input type="password" placeholder="Pegá una clave AIza…" value={keyDraft} onChange={(e) => setKeyDraft(e.target.value)} />
            <button className="pb-btn" onClick={() => { if (keyDraft.trim()) { setCfg({ ...cfg, keys: [...cfg.keys, keyDraft.trim()] }); setKeyDraft(""); } }}>Agregar</button></div>
          <p className="pb-note">Si una cuenta se queda sin crédito, el bot pasa sola a la siguiente. Las claves quedan guardadas solo en este navegador.</p>
          <label>Recorte del gráfico de {plat} (%)</label>
          <LiveView video={video} crop={cfg.crop ?? DEFAULT_CROP} on={sharing} onCrop={(c) => setCfg({ ...cfg, crop: c })} />
          <p className="pb-note">{sharing ? "Arrastrá con el mouse sobre las velas para marcar el área. Cambiar el recorte reinicia la revisión de 5m y 15m." : `Conectá ${plat} para marcar el área con el mouse, o usá los números.`}</p>
          <div className="pb-row">{(["left", "right", "top", "bottom"] as const).map((k) => <input key={k} type="number" min={0} max={45} title={k} value={(cfg.crop ?? DEFAULT_CROP)[k]} onChange={(e) => setCfg({ ...cfg, crop: { ...(cfg.crop ?? DEFAULT_CROP), [k]: +e.target.value } })} />)}</div>
          <p className="pb-note">Izq · Der · Arriba · Abajo. Recortá para que solo queden las velas (sin botones Arriba/Abajo ni la escala de precios).</p>
          <label>Modelo</label><input value={cfg.model} onChange={(e) => setCfg({ ...cfg, model: e.target.value })} />
          <label>Seguridad mínima para entrar: {cfg.threshold}%</label><input type="range" min={90} max={99} value={cfg.threshold} onChange={(e) => setCfg({ ...cfg, threshold: Math.max(90, +e.target.value) })} />
          <label className="pb-check"><input type="checkbox" checked={cfg.useAi} onChange={(e) => setCfg({ ...cfg, useAi: e.target.checked })} /> Exigir confirmación de la IA</label>
          <label className="pb-check"><input type="checkbox" checked={cfg.sound} onChange={(e) => setCfg({ ...cfg, sound: e.target.checked })} /> Sonido en COMPRA y VENTA</label>
          <label className="pb-check"><input type="checkbox" checked={cfg.voice} onChange={(e) => setCfg({ ...cfg, voice: e.target.checked })} /> Voz: "Compra / Venta confirmada"</label>
          <label className="pb-check"><input type="checkbox" checked={cfg.candleBeep} onChange={(e) => setCfg({ ...cfg, candleBeep: e.target.checked })} /> Aviso 5s antes del cierre de vela</label>
          <div className="pb-row"><button className="pb-btn ghost" onClick={() => playSignal("COMPRA")}>Probar ▲</button><button className="pb-btn ghost" onClick={() => playSignal("VENTA")}>Probar ▼</button><button className="pb-btn ghost" onClick={() => speak("Compra confirmada")}>Probar voz</button></div>
          <label>Gestión de capital</label>
          <div className="pb-grid2">{([["balance", "Saldo ($)"], ["riskPct", "Riesgo por operación (%)"], ["goalPct", "Meta diaria (%)"], ["stopPct", "Límite de pérdida (%)"], ["payout", "Pago de la plataforma (%)"]] as const).map(([k, l]) => <label key={k} className="pb-field">{l}<input type="number" min={0} value={cfg[k]} onChange={(e) => setCfg({ ...cfg, [k]: Math.max(0, +e.target.value || 0) })} /></label>)}</div>
          <p className="pb-note">{cfg.balance > 0 ? `Monto sugerido ${money(stake)} · meta ${money((cfg.balance * cfg.goalPct) / 100)} · límite ${money(-(cfg.balance * cfg.stopPct) / 100)}. Solo avisa: no cambia las entradas.` : "Cargá tu saldo para ver el monto sugerido y los avisos de meta y límite."}</p>
          <label>Atajos de teclado</label>
          <p className="pb-note">Espacio: analizar ahora · 1 a 6: paneles · M: sonido · R: reiniciar. No actúan mientras escribís en un campo.</p>
        </div>}
        {err && <p className="pb-err">{err}</p>}
      </main>

      <nav className="pb-tabs" aria-label="Paneles del bot">
        {TABS.map(([k, l], i) => <button key={k} className={tab === k ? "on" : ""} title={`Atajo: ${i + 1}`} onClick={() => setTab(k)}>{l}</button>)}
      </nav>

      {showContext && <div className="pb-modal"><div role="dialog" aria-label="Contexto de la sesión"><header><b>Contexto Crypto IDX · {plat}</b><button className="pb-ico" aria-label="Cerrar contexto" onClick={() => setShowContext(false)}>✕</button></header>{[five, fifteen].map((observation) => observation && <section key={observation.timeframe}><p>{observation.summary}</p><Chart candles={observation.candles} a={observation.analysis} /><ul className="pb-list">{observation.analysis.checks.map((check, i) => <li key={i} className="wait"><b>{check.name}</b><span>{check.detail}</span></li>)}</ul></section>)}<p className="pb-note">Capturas con escalas relativas distintas: los niveles no se comparan como precios. El contexto no garantiza resultados.</p></div></div>}
      {explain && <div className="pb-modal" onClick={() => setExplain(false)}><div onClick={(e) => e.stopPropagation()}>
        <header><b>¿Por qué {decision}?</b><button className="pb-ico" onClick={() => setExplain(false)}>✕</button></header>
        <p className="pb-note">Motor: {eng?.confidence ?? 0}% de confluencia hacia {eng?.bias ?? "—"} (mínimo {cfg.threshold}%). Régimen: {eng?.regime}. Soporte y resistencia marcados en el gráfico.</p>
        <ul className="pb-list">{eng?.checks.map((c, i) => <li key={i} className={c.vote === 1 ? "bull" : c.vote === -1 ? "bear" : "wait"}><b>{c.name}</b><span>{c.detail}</span></li>)}</ul>
        <button className="pb-btn wide" onClick={() => { setExplain(false); void askWhy({ t: Date.now(), pair, exp, dir: decision === "ESPERAR" ? (eng?.bias ?? "ESPERAR") : decision, conf: eng?.confidence ?? 0, price: eng?.price ?? 0 }); }}>Explicar con IA (captura + velas)</button>
        {ai && <div className="pb-card wait"><b>Lo que ve la IA ({ai.confidence}%)</b><p>{ai.reasoning}</p></div>}
      </div></div>}
      {why && <div className="pb-modal" onClick={() => setWhy(null)}><div onClick={(e) => e.stopPropagation()}>
        <header><b>{why.h.dir} {why.h.exp} · {why.h.conf}% {why.h.res === "loss" ? "· ✗ PERDIDA" : why.h.res === "win" ? "· ✓ GANADA" : ""}</b><button className="pb-ico" onClick={() => setWhy(null)}>✕</button></header>
        {why.h.snap?.img && <img className="pb-live" src={`data:image/jpeg;base64,${why.h.snap.img}`} alt="Captura de Binomo en el momento de la señal" />}
        {why.h.snap && why.h.snap.candles.length > 1 && <Chart candles={why.h.snap.candles} a={null} />}
        {why.busy ? <p className="pb-note">La IA está analizando la captura y las velas…</p> : why.error ? <p className="pb-err">{why.error}</p> : <div className={`pb-card ${why.h.res === "loss" ? "bear" : why.h.res === "win" ? "bull" : "wait"}`}><b>{why.h.res === "loss" ? "Por qué falló" : "Por qué esta señal"}</b><p>{why.text}</p></div>}
      </div></div>}
    </div>
  );

  return pip ? <>{createPortal(win, pip.document.body)}<p className="pb-pip-msg">PROFITBOT está abierto en una ventana flotante siempre visible.</p></> : win;
}
