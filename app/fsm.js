// Maquina de estados dos footswitches (A, B, C). Pura e deterministica: o tempo e injetado.
// MODIFICADO: 2 paginas x 6 efeitos. A e B: toque | duplo | longo. C: so marca o tap tempo do delay (nao e efeito).
// Combinacoes: A+B curto = pagina 1, B+C curto = pagina 2, B+C longo = afinador, A+B longo = ORIGINAL <-> MODIFICADO.
// Nota: o toque simples so e confirmado apos a janela de duplo toque (latencia = doubleMs).

export const DEFAULT_TIMING = { debounceMs: 25, doubleMs: 280, longMs: 700, comboWindowMs: 200 };

export const SWITCHES = ['A', 'B', 'C'];
export const GESTURES = ['single', 'double', 'long'];
export const GESTURE_LABEL = { single: 'Toque', double: 'Duplo', long: 'Longo' };
export const PAGE_COUNT = 2;
export const SLOTS_PER_PAGE = 6;
// Slot (1..12) de cada gesto: pagina 1 = 1..6, pagina 2 = 7..12; A = toque/duplo/longo, depois B.
export const slotFor = (page, key, gesture) => (key === 'C' ? null : (page - 1) * SLOTS_PER_PAGE + (key === 'A' ? 0 : 3) + GESTURES.indexOf(gesture) + 1);
export function gestureOfSlot(n) { const i = (n - 1) % SLOTS_PER_PAGE; return { page: Math.ceil(n / SLOTS_PER_PAGE), key: i < 3 ? 'A' : 'B', gesture: GESTURES[i % 3] }; }

export const MODES = { ORIGINAL: 'ORIGINAL', MODIFICADO: 'MODIFICADO' };

export class FootswitchFSM {
  constructor(timing = {}, onEvent = () => {}) {
    this.t = { ...DEFAULT_TIMING, ...timing };
    this.onEvent = onEvent;
    this.mode = MODES.ORIGINAL;
    this.page = 1;
    this.tunerActive = false;
    this.activeSlot = null;
    this.sw = Object.fromEntries(SWITCHES.map((k) => [k, this._blank()]));
    this.combo = null;
  }
  _blank() { return { down: false, downAt: 0, lastEdge: -1e9, taps: 0, lastRelease: 0, longFired: false, inCombo: false }; }
  _emit(ev) { this.onEvent(ev); return ev; }
  // Descarta gestos pendentes e ignora a soltura dos pedais ainda pressionados (ex.: ao entrar/sair do afinador).
  swallow() { for (const k of SWITCHES) { const s = this.sw[k]; s.taps = 0; if (s.down) s.longFired = true; } }

  press(key, now) {
    const s = this.sw[key];
    if (s.down || now - s.lastEdge < this.t.debounceMs) return;
    s.lastEdge = now; s.down = true; s.downAt = now; s.longFired = false;
    const other = SWITCHES.find((k) => k !== key && this.sw[k].down && !this.sw[k].longFired && now - this.sw[k].downAt <= this.t.comboWindowMs);
    if (other && !this.combo) {
      const keys = [other, key].sort(), name = keys.join('+');
      if (name === 'A+B' || name === 'B+C') {
        for (const k of keys) { this.sw[k].inCombo = true; this.sw[k].taps = 0; }
        this.combo = { keys, start: Math.max(this.sw[other].downAt, now), fired: false, name };
      }
    }
  }

  release(key, now) {
    const s = this.sw[key];
    if (!s.down || now - s.lastEdge < this.t.debounceMs) return;
    s.lastEdge = now; s.down = false;
    if (this.combo && this.combo.keys.includes(key)) {
      const c = this.combo;
      if (!c.fired) { c.fired = true; this._emit({ type: 'combo', name: c.name, kind: 'short', at: now }); this._applyCombo(c.name, 'short'); }
      const otherKey = c.keys.find((k) => k !== key);
      this.sw[key].inCombo = false;
      if (!this.sw[otherKey].down) { this.sw[otherKey].inCombo = false; this.combo = null; }
      return;
    }
    if (s.inCombo) { s.inCombo = false; return; }
    if (s.longFired) { s.longFired = false; return; }
    // C no MODIFICADO: cada toque so marca o tempo (no instante em que o pedal desceu)
    if (key === 'C' && this.mode === MODES.MODIFICADO) { if (!this.tunerActive) this._emit({ type: 'tap', at: s.downAt }); return; }
    s.taps += 1; s.lastRelease = now;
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
      if (key === 'C' && this.mode === MODES.MODIFICADO) continue; // C nao tem gestos de efeito
      if (s.down && !s.longFired && now - s.downAt >= this.t.longMs) {
        s.longFired = true; s.taps = 0; this._gesture(key, 'long', now);
      } else if (!s.down && s.taps > 0 && now - s.lastRelease >= this.t.doubleMs) {
        const g = s.taps >= 2 ? 'double' : 'single'; s.taps = 0; this._gesture(key, g, now);
      }
    }
  }

  _applyCombo(name, kind) {
    if (name === 'A+B' && kind === 'long') {
      this.mode = this.mode === MODES.ORIGINAL ? MODES.MODIFICADO : MODES.ORIGINAL;
      this.activeSlot = null; this.page = 1;
      this._emit({ type: 'mode', mode: this.mode });
    } else if (name === 'B+C' && kind === 'long') {
      this.tunerActive = !this.tunerActive;
      this._emit({ type: 'tuner', active: this.tunerActive, mute: true });
    } else if (kind === 'short' && this.mode === MODES.MODIFICADO) {
      this.page = name === 'A+B' ? 1 : 2;
      this._emit({ type: 'page', page: this.page });
    }
  }

  _gesture(key, gesture, now) {
    if (this.tunerActive) { // durante o afinador, qualquer toque simples sai dele
      if (gesture === 'single') { this.tunerActive = false; this._emit({ type: 'tuner', active: false, mute: false }); }
      return;
    }
    if (this.mode === MODES.ORIGINAL) {
      if (gesture === 'double') { this._emit({ type: 'ignored', key, gesture, reason: 'duplo toque nao existe no modo ORIGINAL' }); return; }
      this._emit({ type: gesture === 'long' ? 'original-save' : 'original-preset', key, at: now });
      return;
    }
    const slot = slotFor(this.page, key, gesture);
    if (!slot) return;
    this.activeSlot = slot;
    this._emit({ type: 'slot', slot, key, gesture, page: this.page, at: now });
  }
}
