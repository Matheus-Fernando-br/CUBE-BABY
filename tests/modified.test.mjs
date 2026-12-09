import test from 'node:test';
import assert from 'node:assert/strict';
import { ProfileStore, EffectLibrary, slotFromEffect } from '../app/store.js';
import { newSlot, validateSlot, migrateLegacySlot } from '../app/model.js';
import { buildBankForPage, pageOfSlot, letterOfSlot, PAGES } from '../app/modified.js';
import { validateBank } from '../app/protocol.js';

const orig = Uint8Array.from([4,2,12,6,13,100,14,7,6,7,1,1,1,0,0,0, 4,7,15,12,74,47,19,14,8,8,1,1,1,0,0,0, 6,6,14,3,25,21,5,14,8,2,1,1,1,0,0,0]);
const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };

test('perfil de exemplo gera bancos validos para as 3 paginas (8 slots)', () => {
  const st = new ProfileStore(mem()); const p = st.profiles[0];
  assert.equal(p.slots.length, 8);
  for (const pg of PAGES) { const b = buildBankForPage(p, pg.page, orig); assert.equal(b.length, 48); assert.ok(validateBank(b).ok); }
  assert.ok(p.slots.every((s) => !validateSlot(s).some((m) => /fora de/.test(m))));
});
test('pagina grava campos do slot e preserva secoes, padding e volume original quando volume=null', () => {
  const st = new ProfileStore(mem()); const p = st.profiles[0];
  p.slots[3].gain = 5; p.slots[3].delayFb = 100; p.slots[3].irSlot = 4;
  const b = buildBankForPage(p, 2, orig); // slot 4 = letra A da pagina 2
  assert.equal(b[1], 5); assert.equal(b[4], 100); assert.equal(b[9], 4);
  assert.equal(b[5], orig[5]); assert.deepEqual(Array.from(b.slice(10, 16)), Array.from(orig.slice(10, 16)));
  p.slots[3].volume = 90; assert.equal(buildBankForPage(p, 2, orig)[5], 90);
});
test('slot fora dos limites da pedaleira e recusado', () => {
  const st = new ProfileStore(mem()); const p = st.profiles[0]; p.slots[0].gain = 12;
  assert.throws(() => buildBankForPage(p, 1, orig), /slot invalido/);
});
test('paginas e letras: 1-3 toque, 4-6 duplo, 7-8 longo (C longo = tap tempo)', () => {
  assert.deepEqual([1, 3, 4, 6, 7, 8].map(pageOfSlot), [1, 1, 2, 2, 3, 3]);
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(letterOfSlot), ['A', 'B', 'C', 'A', 'B', 'C']);
});
test('migracao de perfil antigo (escala 0..15) para a escala nativa', () => {
  const m = mem(); m.setItem('cubebaby.profiles.v1', JSON.stringify([{ id: 'x', name: 'velho', slots: Array.from({ length: 9 }, (_, i) => ({ ...newSlot(i + 1), type: 9, gain: 15, delayFb: 15, delayMix: 15, delayTime: 15 })) }]));
  const st = new ProfileStore(m); const s = st.profiles[0].slots[0];
  assert.equal(st.profiles[0].scale, 'native'); assert.equal(s.type, 8); assert.equal(s.gain, 7); assert.equal(s.delayFb, 127); assert.equal(s.delayMix, 118); assert.equal(s.delayTime, 31);
  assert.equal(migrateLegacySlot({ ...newSlot(1), volume: 15 }).volume, 127);
});

test('pagina 3 grava so A e B; C fica como o preset original', () => {
  const st = new ProfileStore(mem()); const p = st.profiles[0]; const b = buildBankForPage(p, 3, orig);
  assert.deepEqual(Array.from(b.slice(32, 48)), Array.from(orig.slice(32, 48)));
  assert.equal(b[0], p.slots[6].type); assert.equal(b[16], p.slots[7].type);
});
test('migracao 9 -> 8 slots: oitavador e wah vao para 7 e 8', () => {
  const m = mem(); const slots = Array.from({ length: 9 }, (_, i) => ({ ...newSlot(i + 1), name: 'n' + (i + 1) }));
  m.setItem('cubebaby.profiles.v1', JSON.stringify([{ id: 'x', name: 'v', scale: 'native', slots }]));
  const q = new ProfileStore(m).profiles[0].slots; assert.equal(q.length, 8);
  assert.deepEqual(q.map((x) => x.name), ['n3', 'n4', 'n5', 'n6', 'n7', 'n8', 'n1', 'n2']); assert.deepEqual(q.map((x) => x.slot), [1, 2, 3, 4, 5, 6, 7, 8]);
});

test('biblioteca de efeitos: semente, criar, aplicar a um slot, persistir', () => {
  const m = mem(); const lib = new EffectLibrary(m); assert.ok(lib.items.length >= 18);
  const e = lib.add({ name: 'Meu som', gain: 5 }); const sl = slotFromEffect(3, e);
  assert.equal(sl.slot, 3); assert.equal(sl.gain, 5); assert.equal(sl.effectId, e.id); assert.equal(sl.name, 'Meu som');
  assert.equal(new EffectLibrary(m).get(e.id).name, 'Meu som');
});
