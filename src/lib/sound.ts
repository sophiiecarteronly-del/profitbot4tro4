let ctx: AudioContext | null = null;
export function playSignal(dir: "COMPRA" | "VENTA") {
  ctx ??= new AudioContext();
  const notes = dir === "COMPRA" ? [523, 659, 784, 1047] : [1047, 784, 659, 523];
  notes.forEach((f, i) => {
    const o = ctx!.createOscillator(), g = ctx!.createGain();
    o.type = dir === "COMPRA" ? "triangle" : "sawtooth";
    o.frequency.value = f;
    const t = ctx!.currentTime + i * 0.12;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.11);
    o.connect(g).connect(ctx!.destination);
    o.start(t); o.stop(t + 0.12);
  });
}

/** Soft tick for the last seconds of the candle. */
export function playTick() {
  ctx ??= new AudioContext();
  const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime;
  o.type = "sine"; o.frequency.value = 880;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.08, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
  o.connect(g).connect(ctx.destination);
  o.start(t); o.stop(t + 0.1);
}

/** Spoken alert with the browser's own voice; silent where the browser has none. */
export function speak(text: string) {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "es-AR"; u.rate = 1.05;
  window.speechSynthesis.cancel(); window.speechSynthesis.speak(u);
}
