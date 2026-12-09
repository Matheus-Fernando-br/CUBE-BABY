// Medidor de nivel a partir do audio USB da pedaleira (entrada "USB-Audio"). Mede o que a pedaleira ENVIA ao PC.
export const toDb = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity);
export function levelStats(samples) {
  let peak = 0, sum = 0;
  for (const v of samples) { const a = Math.abs(v); if (a > peak) peak = a; sum += v * v; }
  return { peak, rms: samples.length ? Math.sqrt(sum / samples.length) : 0 };
}
export const fmtDb = (d) => (Number.isFinite(d) ? d.toFixed(1) : '−∞') + ' dBFS';

export class LevelMeter {
  constructor(onFrame) { this.onFrame = onFrame; this.running = false; this.acc = null; }
  async devices() {
    const tmp = await navigator.mediaDevices.getUserMedia({ audio: true }); tmp.getTracks().forEach((t) => t.stop()); // so para liberar os nomes
    return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  }
  async start(deviceId) {
    this.stop();
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    this.ctx = new AudioContext(); this.an = this.ctx.createAnalyser(); this.an.fftSize = 2048;
    this.ctx.createMediaStreamSource(this.stream).connect(this.an);
    this.buf = new Float32Array(this.an.fftSize); this.running = true;
    const tick = () => {
      if (!this.running) return;
      this.an.getFloatTimeDomainData(this.buf); const s = levelStats(this.buf);
      if (this.acc) { this.acc.n++; this.acc.pw += s.rms * s.rms; this.acc.peak = Math.max(this.acc.peak, s.peak); }
      this.onFrame({ rmsDb: toDb(s.rms), peakDb: toDb(s.peak) }); requestAnimationFrame(tick);
    };
    tick();
  }
  stop() { this.running = false; this.stream?.getTracks().forEach((t) => t.stop()); this.ctx?.close(); this.stream = null; this.ctx = null; }
  // Media (em potencia) e pico durante ms milissegundos
  measure(ms = 5000) {
    return new Promise((resolve) => { this.acc = { n: 0, pw: 0, peak: 0 }; setTimeout(() => { const a = this.acc; this.acc = null; resolve({ rmsDb: toDb(Math.sqrt(a.pw / Math.max(a.n, 1))), peakDb: toDb(a.peak), frames: a.n, at: new Date().toISOString() }); }, ms); });
  }
}
