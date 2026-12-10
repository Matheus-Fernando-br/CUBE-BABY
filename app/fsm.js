// Maquina de estados dos footswitches (A, B, C). Pura e deterministica: o tempo e injetado.
// Gestos: single | double | long por footswitch, e combinacoes A+B / B+C (curto | long).
// Nota: o toque simples so e confirmado apos a janela de duplo toque (latencia = doubleMs).

export const DEFAULT_TIMING = { debounceMs: 25, doubleMs: 280, longMs: 700, comboWindowMs: 90 };

export const SWITCHES = ['A', 'B', 'C'];
export const GESTURE_SLOT = {
  single: { A: 1, B: 2, C: 3 },
  double: { A: 4, B: 5, C: 6 },
  long: { A: 7, B: 8 }, // C longo = liga/desliga o modo tap tempo (nao e slot)
};

export const MODES = { ORIGINAL: 'ORIGINAL', MODIFICADO: 'MODIFICADO' };

export class FootswitchFSM {
  constructor(timing = {}, onEvent = () => {}) {
    this.t = { ...DEFAULT_TIMING, ...timing };
    this.onEvent = onEvent;
    this.mode = MODES.ORIGINAL;
    this.tunerActive = false;
    this.tapMode = false; // modo tap tempo (C longo): os toques em C so marcam o tempo do delay
    this.activeSlot = null;
    this.sw = Object.fromEntries(SWITCHES.map((k) => [k, this._blank()]));
    this.combo = null; // {keys:[a,b], start, fired}
  }
  _blank() {
    return { down: false, downAt: 0, lastEdge: -1e9, taps: 0, lastRelease: 0, longFired: false, inCombo: false };
  }
  _emit(ev) {
    this.onEvent(ev);
    return ev;
  }

  press(key, now) {
    const s = this.sw[key];
    if (s.down || now - s.lastEdge < this.t.debounceMs) return;
    s.lastEdge = now;
    s.down = true;
    s.downAt = now;
    s.longFired = false;
    const other = SWITCHES.find((k) => k !== key && this.sw[k].down && !this.sw[k].longFired && now - this.sw[k].downAt <= this.t.comboWindowMs);
    if (other && !this.combo) {
      const keys = [other, key].sort();
      const name = keys.join('+');
      if (name === 'A+B' || name === 'B+C') {
        for (const k of keys) { this.sw[k].inCombo = true; this.sw[k].taps = 0; }
        this.combo = { keys, start: Math.max(this.sw[other].downAt, now), fired: false, name };
      }
    }
    if (this.tapMode && this.mode === MODES.MODIFICADO && key === 'C' && !this.combo) { s.tapHeld = true; s.taps = 0; this._emit({ type: 'tap', at: now }); }
  }

  release(key, now) {
    const s = this.sw[key];
    if (!s.down || now - s.lastEdge < this.t.debounceMs) return;
    s.lastEdge = now;
    s.down = false;
    if (this.combo && this.combo.keys.includes(key)) {
      const c = this.combo;
      if (!c.fired) { c.fired = true; this._emit({ type: 'combo', name: c.name, kind: 'short', at: now }); this._applyCombo(c.name, 'short'); }
      const otherKey = c.keys.find((k) => k !== key);
      this.sw[key].inCombo = false;
      if (!this.sw[otherKey].down) { this.sw[otherKey].inCombo = false; this.combo = null; }
      return;
    }
    if (s.tapHeld) { s.tapHeld = false; s.longFired = false; s.taps = 0; return; }
    if (s.inCombo) { s.inCombo = false; return; }
    if (s.longFired) { s.longFired = false; return; }
    s.taps += 1;
    s.lastRelease = now;
  }

  tick(now) {
    if (this.combo && !this.combo.fired && this.combo.keys.every((k) => this.sw[k].down) && now - this.combo.start >= this.t.longMs) {
      this.combo.fired = true;
      this._emit({ type: 'combo', name: this.combo.name, kind: 'long', at: now });
      this._applyCombo(this.combo.name, 'long');
    }
    for (const key of SWITCHES) {
      const s = this.sw[key];
      if (s.inCombo) continue;
      if (s.down && !s.longFired && now - s.downAt >= this.t.longMs) {
        s.longFired = true;
        s.taps = 0;
        this._gesture(key, 'long', now);
      } else if (!s.down && s.taps > 0 && now - s.lastRelease >= this.t.doubleMs) {
        const g = s.taps >= 2 ? 'double' : 'single';
        s.taps = 0;
        this._gesture(key, g, now);
      }
    }
  }

  _applyCombo(name, kind) {
    // A+B longo: alterna ORIGINAL <-> MODIFICADO (nao liga/desliga Bluetooth).
    if (name === 'A+B' && kind === 'long') {
      this.mode = this.mode === MODES.ORIGINAL ? MODES.MODIFICADO : MODES.ORIGINAL;
      this.activeSlot = null; this.tapMode = false;
      this._emit({ type: 'mode', mode: this.mode });
    }
    // B+C longo: afinador nos dois modos (saida silenciada enquanto ativo).
    if (name === 'B+C' && kind === 'long') {
      this.tunerActive = !this.tunerActive;
      this._emit({ type: 'tuner', active: this.tunerActive, mute: true });
    }
  }

  _gesture(key, gesture, now) {
    if (this.tunerActive) { // durante o afinador, qualquer toque simples sai dele
      if (gesture === 'single') { this.tunerActive = false; this._emit({ type: 'tuner', active: false, mute: false }); }
      return;
    }
    if (this.mode === MODES.ORIGINAL) {
      // ORIGINAL: so toque simples/longo originais (A/B/C = preset; longo = salvar). Duplo toque nao existe.
      if (gesture === 'double') { this._emit({ type: 'ignored', key, gesture, reason: 'duplo toque nao existe no modo ORIGINAL' }); return; }
      this._emit({ type: gesture === 'long' ? 'original-save' : 'original-preset', key, at: now });
      return;
    }
    // Com o tap tempo ligado, A ou B so desligam o tap (o efeito atual continua; nao troca de slot).
    if (this.tapMode && key !== 'C') { this.tapMode = false; this._emit({ type: 'tap-mode', active: false, at: now, exit: key }); return; }
    if (gesture === 'long' && key === 'C') { this.tapMode = !this.tapMode; this._emit({ type: 'tap-mode', active: this.tapMode, at: now }); return; }
    const slot = GESTURE_SLOT[gesture][key];
    if (!slot) return;
    this.activeSlot = slot;
    this._emit({ type: 'slot', slot, key, gesture, at: now });
  }
}
