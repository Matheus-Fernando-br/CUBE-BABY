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
// Converte ms em passo do delay da pedaleira (0..31). A ESCALA REAL (ms por passo) ainda nao foi medida: faixa estimada, a calibrar.
export const DELAY_MS_RANGE = [40, 1000];
export const delayStepFromMs = (ms, [lo, hi] = DELAY_MS_RANGE, steps = 31) => Math.max(0, Math.min(steps, Math.round(((ms - lo) / (hi - lo)) * steps)));
