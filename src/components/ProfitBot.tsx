import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { analyze, finalDecision, ENTRY_THRESHOLD, type Analysis, type Direction } from "@/lib/engine";
import { ema, type Candle } from "@/lib/indicators";
import { askGemini, type AiResult } from "@/lib/gemini";
import { playSignal } from "@/lib/sound";
import { explainSignal } from "@/lib/explain.functions";
import { useServerFn } from "@tanstack/react-start";
import { DEFAULT_CROP, grabFrame, readCandles, type Crop } from "@/lib/screenReader";

const EXP = { "1m": 1, "3m": 3, "5m": 5 } as const;
type Exp = keyof typeof EXP;
type Tab = "senal" | "grafico" | "ia" | "hist" | "config";
type Hist = { t: number; pair: string; exp: Exp; dir: Direction; conf: number; price: number; res?: "win" | "loss"; snap?: Snap };
type Snap = { candles: Candle[]; img?: string | undefined; checks: string[] };

function snapImage(v: HTMLVideoElement | null, w = 640, q = 0.6): string | undefined {
  if (!v?.videoWidth) return undefined;
  const cv = document.createElement("canvas"); const s = Math.min(1, w / v.videoWidth); cv.width = v.videoWidth * s; cv.height = v.videoHeight * s;
  cv.getContext("2d")!.drawImage(v, 0, 0, cv.width, cv.height); return cv.toDataURL("image/jpeg", q).split(",")[1];
}

/** Shows the real shared Binomo screen and the area the reader uses. */
function LiveView({ video, crop, on }: { video: React.RefObject<HTMLVideoElement | null>; crop: Crop; on: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!on) return;
    const draw = () => { const v = video.current, cv = ref.current; if (!v?.videoWidth || !cv) return;
      cv.width = cv.clientWidth * 2; cv.height = (cv.width * v.videoHeight) / v.videoWidth; const g = cv.getContext("2d")!;
      g.drawImage(v, 0, 0, cv.width, cv.height); g.strokeStyle = "#fc3"; g.lineWidth = 3; g.setLineDash([8, 5]);
      g.strokeRect((cv.width * crop.left) / 100, (cv.height * crop.top) / 100, cv.width * (1 - (crop.left + crop.right) / 100), cv.height * (1 - (crop.top + crop.bottom) / 100)); };
    draw(); const id = setInterval(draw, 1000); return () => clearInterval(id);
  }, [on, crop, video]);
  return on ? <canvas ref={ref} className="pb-live" title="Tu pantalla de Binomo en vivo. El recuadro dorado es lo que lee el bot." /> : null;
}
type Cfg = { keys: string[]; active: number; model: string; useAi: boolean; sound: boolean; threshold: number; crop: Crop; platform: "Binomo" | "Stockity" };
const DEF: Cfg = { keys: [], active: 0, model: "gemini-2.5-flash", useAi: true, sound: true, threshold: ENTRY_THRESHOLD, crop: DEFAULT_CROP, platform: "Binomo" };

function useLocal<T>(key: string, init: T) {
  const [v, setV] = useState<T>(init);
  useEffect(() => { try { const s = localStorage.getItem(key); if (s) setV({ ...init, ...JSON.parse(s) } as T); } catch { /* ignore */ } }, []); // eslint-disable-line
  const set = useCallback((n: T) => { setV(n); try { localStorage.setItem(key, JSON.stringify(n)); } catch { try { localStorage.setItem(key, JSON.stringify(n, (k, v) => (k === "img" ? undefined : v))); } catch { /* storage full */ } } }, [key]);
  return [v, set] as const;
}

function Chart({ candles, a }: { candles: Candle[]; a: Analysis | null }) {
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
  }, [candles, a]);
  return <canvas ref={ref} className="pb-chart" />;
}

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

  const rawDecision = finalDecision(eng, cfg.useAi && cfg.keys.length ? (ai ? { direction: ai.direction, confidence: ai.confidence } : { direction: "ESPERAR", confidence: 0 }) : null, cfg.threshold);

  // Anti flip-flop: a signal must repeat on 3 consecutive reads (~6 s), then it stays locked until expiry.
  const streak = useRef<{ dir: Direction; n: number }>({ dir: "ESPERAR", n: 0 });
  const [lock, setLock] = useState<{ dir: Direction; until: number } | null>(null);
  const [now, setNow] = useState(0);
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);
  useEffect(() => {
    if (lock && Date.now() < lock.until) return;
    const st = streak.current;
    if (rawDecision === st.dir) st.n++; else { st.dir = rawDecision; st.n = 1; }
    if (rawDecision !== "ESPERAR" && st.n >= 3) { setLock({ dir: rawDecision, until: Date.now() + EXP[exp] * 60000 }); st.n = 0; }
    else if (lock) setLock(null);
  }, [frames]); // eslint-disable-line
  const decision: Direction = lock && (now || Date.now()) < lock.until ? lock.dir : "ESPERAR";
  const lockLeft = lock && decision !== "ESPERAR" ? Math.max(0, Math.ceil((lock.until - now) / 1000)) : 0;

  // Reads the real Binomo chart from the shared screen every 2 s.
  useEffect(() => {
    if (!sharing) { setCandles([]); setEng(null); return; }
    const tick = () => {
      const v = video.current; if (!v) return;
      if (v.paused || v.readyState < 2 || !(v.srcObject as MediaStream | null)?.active) { setErr(`La pantalla de ${plat} se cortó. Tocá Reiniciar o volvé a conectar.`); return; }
      const f = grabFrame(v, cfg.crop ?? DEFAULT_CROP); if (!f) return;
      const c = readCandles(f);
      if (c.length < 40) { setErr(`Leo ${c.length} velas en pantalla: alejá el zoom del gráfico de Binomo o ajustá el recorte en Config (mínimo 40).`); setCandles(c); setEng(null); return; }
      setErr(""); setCandles(c); setEng(analyze(c, EXP[exp], cfg.threshold)); setFrames((n) => n + 1);
    };
    tickRef.current = tick; tick();
    const id = setInterval(tick, 2000);
    return () => clearInterval(id);
  }, [sharing, exp, cfg.threshold, cfg.crop, runId, plat]); // eslint-disable-line

  const runAi = useCallback(async () => {
    if (!cfg.keys.length || aiBusy) return;
    setAiBusy(true);
    const guard = setTimeout(() => setAiBusy(false), 30000);
    try {
      let img: string | null = null;
      const v = video.current;
      if (sharing && v?.videoWidth) { const cv = document.createElement("canvas"); const s = Math.min(1, 1280 / v.videoWidth); cv.width = v.videoWidth * s; cv.height = v.videoHeight * s; cv.getContext("2d")!.drawImage(v, 0, 0, cv.width, cv.height); img = cv.toDataURL("image/jpeg", 0.7).split(",")[1] ?? null; }
      const r = await askGemini(cfg.keys, cfg.active, cfg.model, `${pair} (${plat})`, `${EXP[exp]} minuto(s)`, eng, img);
      setAi(r); if (r.keyIndex !== cfg.active) setCfg({ ...cfg, active: r.keyIndex });
    } catch (e) { setErr(e instanceof Error ? e.message : "Error IA"); }
    finally { clearTimeout(guard); setAiBusy(false); }
  }, [cfg, aiBusy, sharing, pair, plat, exp, eng, setCfg]);

  // Ask the AI only when the engine already sees a 90%+ setup: saves credits.
  useEffect(() => { if (cfg.useAi && eng?.direction !== "ESPERAR" && eng && !aiBusy) void runAi(); }, [eng?.direction, eng?.confidence]); // eslint-disable-line

  useEffect(() => {
    if (decision === "ESPERAR" || !eng) return;
    const key = `${decision}-${lock?.until}`;
    if (lastAlert.current === key) return; lastAlert.current = key;
    if (cfg.sound) playSignal(decision);
    setHist({ items: [{ t: Date.now(), pair, exp, dir: decision, conf: eng.confidence, price: eng.price, snap: { candles: candles.slice(-60), img: snapImage(video.current, 480, 0.5), checks: eng.checks.map((c) => `${c.name}: ${c.detail}`) } }, ...hist.items.map((h, k) => (k >= 9 && h.snap?.img ? { ...h, snap: { candles: h.snap.candles, checks: h.snap.checks } } : h))].slice(0, 40) });
  }, [decision, lock?.until]); // eslint-disable-line

  async function share() {
    if (sharing) { (video.current?.srcObject as MediaStream | null)?.getTracks().forEach((t) => t.stop()); setSharing(false); return; }
    try { const s = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 1 } }); if (video.current) { video.current.srcObject = s; await video.current.play(); } s.getVideoTracks()[0]!.onended = () => setSharing(false); setSharing(true); } catch { /* cancelled */ }
  }

  function analyzeNow() { tickRef.current(); if (cfg.keys.length) void runAi(); }
  function restart(clearMemory: boolean) {
    setAi(null); setAiBusy(false); setEng(null); setCandles([]); setErr(""); setFrames(0); lastAlert.current = ""; setLock(null); streak.current = { dir: "ESPERAR", n: 0 };
    if (clearMemory) { setHist({ items: [] }); setWhy(null); }
    else setHist({ items: hist.items.map(({ snap, ...h }) => (snap ? { ...h, snap: { candles: snap.candles.slice(-40), checks: snap.checks } } : h)).slice(0, 20) });
    setRunId((n) => n + 1);
  }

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
    if (pip) return;
    const sx = e.clientX - pos.x, sy = e.clientY - pos.y;
    const mv = (ev: PointerEvent) => setPos({ x: Math.max(0, ev.clientX - sx), y: Math.max(0, ev.clientY - sy) });
    const upH = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", upH); };
    window.addEventListener("pointermove", mv); window.addEventListener("pointerup", upH);
  }

  const wins = hist.items.filter((h) => h.res === "win").length, losses = hist.items.filter((h) => h.res === "loss").length;
  const shownConf = eng ? (cfg.useAi && ai ? Math.min(eng.confidence, ai.confidence) : eng.confidence) : 0;
  const dirCls = decision === "COMPRA" ? "bull" : decision === "VENTA" ? "bear" : "wait";

  const win = (
    <div className={`pb-win ${pip ? "in-pip" : ""}`} style={pip ? undefined : { left: pos.x, top: pos.y }}>
      <video ref={video} muted playsInline hidden />
      <header className="pb-head" onPointerDown={drag}>
        <span className="pb-logo">PROFITBOT <b>4.0</b></span>
        <span className={`pb-dot ${err ? "off" : ""}`} title={err || "En vivo"} />
        <button className="pb-ico" onClick={() => restart(false)} title="Reiniciar el bot">⟳</button>
        <button className="pb-ico" onClick={pip ? () => pip.close() : openPip} title="Ventana siempre visible">{pip ? "⤡" : "⧉"}</button>
      </header>
      <div className="pb-bar">
        <button className="pb-chip" title="Cambiar plataforma" disabled={sharing} onClick={() => setCfg({ ...cfg, platform: plat === "Binomo" ? "Stockity" : "Binomo" })}>{plat}</button>
        <button className={`pb-chip live ${sharing ? "on" : ""}`} onClick={share}>{sharing ? `● ${plat} en vivo` : `◉ Conectar ${plat}`}</button>
        {(Object.keys(EXP) as Exp[]).map((k) => <button key={k} className={`pb-chip ${exp === k ? "on" : ""}`} onClick={() => setExp(k)}>{k}</button>)}
      </div>

      <main className="pb-body">
        {tab === "senal" && <>
          {!sharing && <div className="pb-card wait"><b>Conectá la pantalla de {plat}</b><p>Elegí Binomo o Stockity arriba, tocá "Conectar" y elegí la pestaña donde tenés abierto Crypto IDX. El bot lee las velas reales de tu gráfico.</p></div>}
          <LiveView video={video} crop={cfg.crop ?? DEFAULT_CROP} on={sharing} />
          {sharing && <p className="pb-note">Arriba: tu pantalla real de {plat}. Si no es Crypto IDX, tocá "● {plat} en vivo" y elegí la pestaña correcta. Abajo: las velas que leyó el bot.</p>}
          <Chart candles={candles} a={eng} />
          <div className={`pb-signal ${dirCls}`}>
            <div>
              <small>SEÑAL {cfg.useAi && cfg.keys.length ? "MOTOR + IA" : "MOTOR"}</small>
              <strong>{decision === "COMPRA" ? "▲ COMPRA" : decision === "VENTA" ? "▼ VENTA" : "ESPERAR"}</strong>
              {lockLeft > 0 && <small>Señal fija · vence en {Math.floor(lockLeft / 60)}:{String(lockLeft % 60).padStart(2, "0")}</small>}
              <small>Sesgo: {eng?.bias ?? "—"} · {eng?.regime ?? "cargando"}</small>
            </div>
            <div className="pb-ring" style={{ ["--p" as string]: shownConf }}><span>{shownConf}%</span></div>
          </div>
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

        {tab === "ia" && <>
          <button className="pb-btn ghost wide" onClick={share}>{sharing ? `■ Dejar de compartir ${plat}` : `◉ Compartir pantalla de ${plat}`}</button>
          <p className="pb-note">{sharing ? `La IA mira tu gráfico real de ${plat} en cada análisis.` : "Sin compartir, la IA solo usa los datos del motor."}</p>
          {ai ? <div className={`pb-card ${ai.direction === "COMPRA" ? "bull" : ai.direction === "VENTA" ? "bear" : "wait"}`}><b>Gemini: {ai.direction} · {ai.confidence}%</b><p>{ai.reasoning}</p></div> : <p className="pb-note">{cfg.keys.length ? "La IA se consulta sola cuando el motor llega al 90%, o con el botón Analizar." : "Agregá tu clave de Google en Configuración."}</p>}
        </>}

        {tab === "hist" && <ul className="pb-list">{hist.items.length === 0 && <li className="wait"><span>Todavía no hubo entradas ≥ {cfg.threshold}%.</span></li>}
          {hist.items.map((h, i) => <li key={h.t} className={h.dir === "COMPRA" ? "bull" : "bear"}><b>{h.dir} {h.pair} {h.exp} · {h.conf}%</b><span>{new Date(h.t).toLocaleTimeString()}
            <button className={`pb-mini ${h.res === "win" ? "on" : ""}`} onClick={() => { const it = [...hist.items]; it[i] = { ...h, res: "win" }; setHist({ items: it }); }}>✓</button>
            <button className={`pb-mini ${h.res === "loss" ? "on" : ""}`} onClick={() => { const it = [...hist.items]; it[i] = { ...h, res: "loss" }; setHist({ items: it }); }}>✗</button>
            <button className="pb-mini" title="Explicar con IA" onClick={() => void askWhy(h)}>?</button></span></li>)}</ul>}

        {tab === "config" && <div className="pb-cfg">
          <label>Claves API de Google (Gemini)</label>
          {cfg.keys.map((k, i) => <div key={i} className="pb-key"><span className={i === cfg.active ? "on" : ""}>{i === cfg.active ? "● " : ""}Cuenta {i + 1} · …{k.slice(-4)}</span>
            <button className="pb-mini" onClick={() => setCfg({ ...cfg, active: i })}>Usar</button>
            <button className="pb-mini" onClick={() => setCfg({ ...cfg, keys: cfg.keys.filter((_, j) => j !== i), active: 0 })}>✗</button></div>)}
          <div className="pb-row"><input type="password" placeholder="Pegá una clave AIza…" value={keyDraft} onChange={(e) => setKeyDraft(e.target.value)} />
            <button className="pb-btn" onClick={() => { if (keyDraft.trim()) { setCfg({ ...cfg, keys: [...cfg.keys, keyDraft.trim()] }); setKeyDraft(""); } }}>Agregar</button></div>
          <p className="pb-note">Si una cuenta se queda sin crédito, el bot pasa sola a la siguiente. Las claves quedan guardadas solo en este navegador.</p>
          <label>Recorte del gráfico de {plat} (%)</label>
          <div className="pb-row">{(["left", "right", "top", "bottom"] as const).map((k) => <input key={k} type="number" min={0} max={45} title={k} value={(cfg.crop ?? DEFAULT_CROP)[k]} onChange={(e) => setCfg({ ...cfg, crop: { ...(cfg.crop ?? DEFAULT_CROP), [k]: +e.target.value } })} />)}</div>
          <p className="pb-note">Izq · Der · Arriba · Abajo. Recortá para que solo queden las velas (sin botones Arriba/Abajo ni la escala de precios).</p>
          <label>Modelo</label><input value={cfg.model} onChange={(e) => setCfg({ ...cfg, model: e.target.value })} />
          <label>Seguridad mínima para entrar: {cfg.threshold}%</label><input type="range" min={90} max={99} value={cfg.threshold} onChange={(e) => setCfg({ ...cfg, threshold: +e.target.value })} />
          <label className="pb-check"><input type="checkbox" checked={cfg.useAi} onChange={(e) => setCfg({ ...cfg, useAi: e.target.checked })} /> Exigir confirmación de la IA</label>
          <label className="pb-check"><input type="checkbox" checked={cfg.sound} onChange={(e) => setCfg({ ...cfg, sound: e.target.checked })} /> Sonido en COMPRA y VENTA</label>
          <div className="pb-row"><button className="pb-btn ghost" onClick={() => playSignal("COMPRA")}>Probar ▲</button><button className="pb-btn ghost" onClick={() => playSignal("VENTA")}>Probar ▼</button></div>
        </div>}
        {err && <p className="pb-err">{err}</p>}
      </main>

      <nav className="pb-tabs">
        {([["senal", "Señal"], ["grafico", "Análisis"], ["ia", "IA"], ["hist", "Historial"], ["config", "Config"]] as [Tab, string][]).map(([k, l]) => <button key={k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>)}
      </nav>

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
