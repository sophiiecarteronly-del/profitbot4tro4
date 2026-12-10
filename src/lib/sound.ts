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
