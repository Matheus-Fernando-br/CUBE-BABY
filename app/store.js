// Banco local de perfis (9 slots por perfil). localStorage no navegador; storage injetavel p/ testes.
import { newSlot, validateSlot, EXAMPLE_PRESETS, migrateLegacySlot, APPROX_SLOTS } from './model.js';

const KEY = 'cubebaby.profiles.v1';
const uid = () => Math.random().toString(36).slice(2, 10);

export class ProfileStore {
  constructor(storage = globalThis.localStorage) {
    this.storage = storage;
    this.profiles = [];
    this.load();
  }
  load() {
    try { this.profiles = JSON.parse(this.storage?.getItem(KEY) || '[]'); } catch { this.profiles = []; }
    let migrated = false;
    for (const p of this.profiles) if (p.scale !== 'native') { p.slots = p.slots.map((x) => migrateLegacySlot(x)); p.scale = 'native'; migrated = true; }
    if (!this.profiles.length) this.profiles = [this.createExample(false)];
    if (migrated) this.save();
  }
  save() { this.storage?.setItem(KEY, JSON.stringify(this.profiles)); }
  createExample(persist = true) {
    const slots = Array.from({ length: 9 }, (_, i) => ({ ...newSlot(i + 1), ...(EXAMPLE_PRESETS[i] || {}), slot: i + 1 }));
    const p = { id: uid(), name: 'Exemplo — 9 timbres', scale: 'native', slots, createdAt: Date.now() };
    if (persist) { this.profiles.push(p); this.save(); }
    return p;
  }
  createApprox() {
    const slots = Array.from({ length: 9 }, (_, i) => ({ ...newSlot(i + 1), ...APPROX_SLOTS[i], slot: i + 1 }));
    const p = { id: uid(), name: 'Aproximações (efeitos não nativos)', scale: 'native', slots, createdAt: Date.now() };
    this.profiles.push(p); this.save(); return p;
  }
  create(name) { const p = { id: uid(), name, scale: 'native', slots: Array.from({ length: 9 }, (_, i) => newSlot(i + 1)), createdAt: Date.now() }; this.profiles.push(p); this.save(); return p; }
  get(id) { return this.profiles.find((p) => p.id === id); }
  rename(id, name) { this.get(id).name = name; this.save(); }
  duplicate(id) { const s = this.get(id); const c = { ...structuredClone(s), id: uid(), name: s.name + ' (cópia)', createdAt: Date.now() }; this.profiles.push(c); this.save(); return c; }
  remove(id) { this.profiles = this.profiles.filter((p) => p.id !== id); this.save(); }
  move(id, delta) { const i = this.profiles.findIndex((p) => p.id === id), j = i + delta; if (j < 0 || j >= this.profiles.length) return; [this.profiles[i], this.profiles[j]] = [this.profiles[j], this.profiles[i]]; this.save(); }
  swapSlots(id, a, b) { const p = this.get(id); [p.slots[a - 1], p.slots[b - 1]] = [p.slots[b - 1], p.slots[a - 1]]; p.slots.forEach((s, i) => (s.slot = i + 1)); this.save(); }
  updateSlot(id, n, patch) { Object.assign(this.get(id).slots[n - 1], patch); this.save(); }
  validate(id) { return this.get(id).slots.map((s) => ({ slot: s.slot, issues: validateSlot(s) })); }
  exportJson() { return JSON.stringify({ format: 'cubebaby-profiles', version: 1, profiles: this.profiles }, null, 2); }
  importJson(txt) { const d = JSON.parse(txt); if (d.format !== 'cubebaby-profiles') throw new Error('arquivo inválido'); for (const p of d.profiles) { if (p.slots?.length !== 9) throw new Error('perfil sem 9 slots'); this.profiles.push({ ...p, scale: 'native', slots: p.scale === 'native' ? p.slots : p.slots.map((x) => migrateLegacySlot(x)), id: uid() }); } this.save(); }
}
