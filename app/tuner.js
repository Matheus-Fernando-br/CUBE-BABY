// Afinador cromatico: detecta a frequencia (autocorrelacao) do audio USB da pedaleira e converte em nota + desvio em cents.
const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export function noteFromFreq(f, a4 = 440) {
  const n = 12 * Math.log2(f / a4) + 69, r = Math.round(n);
  return { name: NOTES[((r % 12) + 12) % 12], octave: Math.floor(r / 12) - 1, cents: Math.round((n - r) * 100), freq: f };
}
// Retorna a frequencia em Hz ou null (silencio/sem tom claro).
export function detectPitch(buf, sampleRate) {
  const N = buf.length; let rms = 0;
  for (let i = 0; i < N; i++) rms += buf[i] * buf[i];
  if (Math.sqrt(rms / N) < 0.01) return null;
  const minLag = Math.floor(sampleRate / 1000), maxLag = Math.min(Math.floor(sampleRate / 60), N >> 1); // 60 Hz..1 kHz
  const c = new Float32Array(maxLag + 1);
  for (let lag = 0; lag <= maxLag; lag++) { let s = 0; for (let i = 0; i < N - lag; i++) s += buf[i] * buf[i + lag]; c[lag] = s; }
  let d = minLag; while (d < maxLag && c[d] > c[d + 1]) d++; // sai do primeiro "vale"
  let best = -1, pos = -1;
  for (let i = d; i <= maxLag; i++) if (c[i] > best) { best = c[i]; pos = i; }
  if (pos <= minLag || pos >= maxLag || best < 0.3 * c[0]) return null; // sem periodicidade suficiente
  const x1 = c[pos - 1], x2 = c[pos], x3 = c[pos + 1], a = (x1 + x3 - 2 * x2) / 2, b = (x3 - x1) / 2;
  return sampleRate / (a ? pos - b / (2 * a) : pos);
}

export class PitchListener {
  constructor(onPitch) { this.onPitch = onPitch; }
  async devices() {
    const t = await navigator.mediaDevices.getUserMedia({ audio: true }); t.getTracks().forEach((x) => x.stop());
    return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  }
  async start(deviceId) {
    this.stop();
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: deviceId ? { exact: deviceId } : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    this.ctx = new AudioContext(); const an = this.ctx.createAnalyser(); an.fftSize = 2048;
    this.ctx.createMediaStreamSource(this.stream).connect(an);
    const buf = new Float32Array(an.fftSize), recent = []; let lastOk = 0;
    this.timer = setInterval(() => {
      an.getFloatTimeDomainData(buf); const f = detectPitch(buf, this.ctx.sampleRate), now = performance.now();
      if (f) { recent.push(f); if (recent.length > 5) recent.shift(); lastOk = now; const m = [...recent].sort((a, b) => a - b)[recent.length >> 1]; this.onPitch(noteFromFreq(m)); }
      else if (now - lastOk > 700) { recent.length = 0; this.onPitch(null); }
    }, 80);
  }
  stop() { clearInterval(this.timer); this.stream?.getTracks().forEach((t) => t.stop()); this.ctx?.close(); this.stream = this.ctx = null; }
}
