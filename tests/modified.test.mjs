import test from 'node:test';
import assert from 'node:assert/strict';
import { ProfileStore, EffectLibrary, slotFromEffect } from '../app/store.js';
import { newSlot, validateSlot, migrateLegacySlot } from '../app/model.js';
import { buildBankForSlot, buildPersistentBank, slotToPresetBytes, pageOfSlot, PAGES } from '../app/modified.js';
import { slotFor, gestureOfSlot } from '../app/fsm.js';
import { validateBank } from '../app/protocol.js';

const orig = Uint8Array.from([4,2,12,6,13,100,14,7,6,7,1,1,1,0,0,0, 4,7,15,12,74,47,19,14,8,8,1,1,1,0,0,0, 6,6,14,3,25,21,5,14,8,2,1,1,1,0,0,0]);
const mem = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };

test('perfil padrao: 12 efeitos validos, cada um vira um banco com A=B=C', () => {
  const st = new ProfileStore(mem()); const p = st.profiles[0];
  assert.equal(p.slots.length, 12);
  for (let n = 1; n <= 12; n++) { const b = buildBankForSlot(p, n, orig); assert.ok(validateBank(b).ok); assert.deepEqual(Array.from(b.slice(16, 32)), Array.from(b.slice(0, 16))); assert.deepEqual(Array.from(b.slice(32)), Array.from(b.slice(0, 16))); }
  assert.ok(p.slots.every((s) => !validateSlot(s).some((m) => /fora de/.test(m))));
});
test('efeito preserva volume, secoes e IR do preset original A quando null', () => {
  const st = new ProfileStore(mem()); const p = st.profiles[0];
  p.slots[3].gain = 5; p.slots[3].delayFb = 100;
  const b = buildBankForSlot(p, 4, orig);
  assert.equal(b[1], 5); assert.equal(b[4], 100); assert.equal(b[9], orig[9]);
  assert.equal(b[5], orig[5]); assert.deepEqual(Array.from(b.slice(10, 16)), Array.from(orig.slice(10, 16)));
  p.slots[3].volume = 90; p.slots[3].irSlot = 4; const b2 = buildBankForSlot(p, 4, orig); assert.equal(b2[5], 90); assert.equal(b2[9], 4);
});
test('efeito fora dos limites da pedaleira e recusado', () => {
  const st = new ProfileStore(mem()); const p = st.profiles[0]; p.slots[0].gain = 12;
  assert.throws(() => buildBankForSlot(p, 1, orig), /efeito invalido/);
});
test('paginas e gestos: pagina 1 = 1..6, pagina 2 = 7..12; A toque/duplo/longo, depois B', () => {
  assert.deepEqual(PAGES.map((p) => p.slots), [[1, 2, 3, 4, 5, 6], [7, 8, 9, 10, 11, 12]]);
  assert.equal(slotFor(2, 'B', 'long'), 12); assert.equal(slotFor(1, 'C', 'single'), null);
  assert.deepEqual(gestureOfSlot(9), { page: 2, key: 'A', gesture: 'long' }); assert.deepEqual([6, 7].map(pageOfSlot), [1, 2]);
});
test('perfil antigo de 8 slots e trocado pelo padrao de 12', () => {
  const m = mem(); m.setItem('cubebaby.profiles.v2', JSON.stringify([{ id: 'x', name: 'v', scale: 'native', slots: Array.from({ length: 8 }, (_, i) => newSlot(i + 1)) }]));
  assert.equal(new ProfileStore(m).profiles[0].slots.length, 12);
});
test('migracao de slot antigo (escala 0..15) para a escala nativa', () => { assert.equal(migrateLegacySlot({ ...newSlot(1), volume: 15 }).volume, 127); });

test('biblioteca de efeitos: semente, criar, aplicar a um slot, persistir', () => {
  const m = mem(); const lib = new EffectLibrary(m); assert.ok(lib.items.length >= 21);
  const e = lib.add({ name: 'Meu som', gain: 5 }); const sl = slotFromEffect(3, e);
  assert.equal(sl.slot, 3); assert.equal(sl.gain, 5); assert.equal(sl.effectId, e.id); assert.equal(sl.name, 'Meu som');
  assert.equal(new EffectLibrary(m).get(e.id).name, 'Meu som');
});

test('banco permanente: um efeito diferente em cada pedal, herdando volume/secoes do preset original do mesmo pedal', () => {
  const st = new ProfileStore(mem()); const p = st.profiles[0];
  const b = buildPersistentBank(p, [1, 4, 7], orig);
  assert.equal(b.length, 48); assert.ok(validateBank(b).ok);
  [1, 4, 7].forEach((n, i) => assert.deepEqual(Array.from(b.slice(i * 16, i * 16 + 16)), slotToPresetBytes(p.slots[n - 1], orig.slice(i * 16, i * 16 + 16))));
  // bytes que o slot nao controla (secoes/padding 10..15) vem do proprio pedal no banco original
  for (let i = 0; i < 3; i++) assert.deepEqual(Array.from(b.slice(i * 16 + 10, i * 16 + 16)), Array.from(orig.slice(i * 16 + 10, i * 16 + 16)));
});

test('banco permanente recusa escolha invalida, slot vazio e banco original ausente', () => {
  const st = new ProfileStore(mem()); const p = st.profiles[0];
  assert.throws(() => buildPersistentBank(p, [1, 2], orig), /cada pedal/);
  assert.throws(() => buildPersistentBank(p, [1, 2, 99], orig), /pedal C/);
  assert.throws(() => buildPersistentBank(p, [1, 2, 3], null), /original/);
  const q = structuredClone(p); q.slots[1] = { ...q.slots[1], empty: true };
  assert.throws(() => buildPersistentBank(q, [1, 2, 3], orig), /pedal B esta vazio/);
});
