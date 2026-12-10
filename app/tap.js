// Tap tempo: media dos intervalos entre toques (reinicia apos uma pausa longa). Funcao pura; o tempo e injetado.
export class TapTempo {
  constructor({ resetMs = 2000, keep = 6 } = {}) { this.resetMs = resetMs; this.keep = keep; this.taps = []; }
  tap(now) {
    if (this.taps.length && now - this.taps.at(-1) > this.resetMs) this.taps = [];
    this.taps.push(now); if (this.taps.length > this.keep + 1) this.taps.shift();
    return this.result();
  }
  reset() { this.taps = []; }
  result() {
    if (this.taps.length < 2) return null;
    const d = []; for (let i = 1; i < this.taps.length; i++) d.push(this.taps[i] - this.taps[i - 1]);
    const ms = d.reduce((a, b) => a + b, 0) / d.length;
    return { ms: Math.round(ms), bpm: Math.round((60000 / ms) * 10) / 10, taps: this.taps.length };
  }
}
// Converte ms em passo do delay da pedaleira (0..31). Escala real do firmware (REA): atraso = 2400 + 450*passo amostras a 48 kHz
// = 50 + 9,375 ms por passo (50..340 ms). Tempos maiores sao divididos por 2 (colcheia, semicolcheia) ate caber.
export const DELAY_MS_RANGE = [50, 340.625];
export const msFromDelayStep = (s) => 50 + 9.375 * s;
export function delayStepFromMs(ms, steps = 31) {
  if (!(ms > 0)) return 0;
  let m = ms; while (m > DELAY_MS_RANGE[1] + 4) m /= 2;
  return Math.max(0, Math.min(steps, Math.round((m - 50) / 9.375)));
}
