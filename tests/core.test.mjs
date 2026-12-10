import test from 'node:test';
import assert from 'node:assert/strict';
import { FootswitchFSM, MODES } from '../app/fsm.js';
import { authorizeSend, checkIdentity } from '../app/safety.js';
import { parseWav, validateIr, convertIr } from '../app/ir.js';
import { ProfileStore } from '../app/store.js';
import { buildBackup, verifyBackup } from '../app/backup.js';
import { effectStatus, validateSlot, newSlot } from '../app/model.js';

const mk = () => { const ev = []; const f = new FootswitchFSM({}, (e) => ev.push(e)); return { f, ev }; };
const tap = (f, k, t, hold = 60) => { f.press(k, t); f.release(k, t + hold); };
const run = (f, from, to) => { for (let t = from; t <= to; t += 10) f.tick(t); };

test('ORIGINAL: toque simples A -> preset', () => {
  const { f, ev } = mk(); tap(f, 'A', 0); run(f, 0, 400);
  assert.equal(ev.at(-1).type, 'original-preset');
});
test('MODIFICADO: single/double/long -> slots 1..8', () => {
  const { f, ev } = mk(); f.mode = MODES.MODIFICADO;
  tap(f, 'B', 0); run(f, 0, 500);
  tap(f, 'C', 1000); tap(f, 'C', 1150); run(f, 1000, 1700);
  f.press('A', 2000); run(f, 2000, 2800); f.release('A', 2850);
  const slots = ev.filter((e) => e.type === 'slot').map((e) => e.slot);
  assert.deepEqual(slots, [2, 6, 7]);
});
test('A+B longo alterna modo e NÃO dispara slots', () => {
  const { f, ev } = mk();
  f.press('A', 0); f.press('B', 30); run(f, 0, 900); f.release('A', 950); f.release('B', 960);
  assert.equal(f.mode, MODES.MODIFICADO);
  assert.equal(ev.filter((e) => e.type === 'slot' || e.type === 'original-preset').length, 0);
  f.press('A', 2000); f.press('B', 2020); run(f, 2000, 2900); f.release('A', 2950); f.release('B', 2960);
  assert.equal(f.mode, MODES.ORIGINAL);
});
test('B+C longo abre afinador nos dois modos e muta', () => {
  for (const mode of [MODES.ORIGINAL, MODES.MODIFICADO]) {
    const { f, ev } = mk(); f.mode = mode;
    f.press('B', 0); f.press('C', 20); run(f, 0, 900); f.release('B', 950); f.release('C', 955);
    const t = ev.find((e) => e.type === 'tuner');
    assert.ok(t.active && t.mute);
  }
});
test('debounce ignora ruido', () => {
  const { f, ev } = mk(); f.press('A', 0); f.release('A', 5); f.press('A', 8); f.release('A', 12); run(f, 0, 500);
  assert.equal(ev.length, 0);
});
test('seguranca: envio bloqueado sem identidade/allowlist', () => {
  const id = checkIdentity({ midiName: 'Outro', boardRevision: '' });
  assert.equal(id.ok, false);
  assert.equal(authorizeSend([0xf0, 1, 0xf7], { readOnly: true, identity: id }).allowed, false);
  assert.equal(authorizeSend([0xf0, 1, 0xf7], { readOnly: false, identity: { ok: true }, backupComplete: true, userConfirmed: true }).allowed, false);
});
test('IR: converte WAV 16-bit stereo p/ 4096 B', () => {
  const frames = 2000, buf = Buffer.alloc(44 + frames * 4);
  buf.write('RIFF', 0); buf.writeUInt32LE(buf.length - 8, 4); buf.write('WAVEfmt ', 8); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(2, 22); buf.writeUInt32LE(48000, 24); buf.writeUInt32LE(48000 * 4, 28);
  buf.writeUInt16LE(4, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(frames * 4, 40);
  for (let i = 0; i < frames; i++) { const v = Math.round(20000 * Math.exp(-i / 200) * Math.sin(i / 3)); buf.writeInt16LE(v, 44 + i * 4); buf.writeInt16LE(v, 46 + i * 4); }
  const wav = parseWav(new Uint8Array(buf));
  const v = validateIr(wav);
  assert.ok(v.ok && v.warnings.length >= 3);
  assert.equal(convertIr(wav).length, 4096);
});
test('perfis: 8 slots, duplicar, exportar/importar', () => {
  const mem = new Map(); const st = new ProfileStore({ getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) });
  const p = st.profiles[0]; assert.equal(p.slots.length, 8);
  const c = st.duplicate(p.id); st.swapSlots(c.id, 1, 8); assert.equal(st.get(c.id).slots[0].slot, 1);
  const json = st.exportJson(); st.importJson(json); assert.ok(st.profiles.length >= 4);
});
test('backup: incompleto é recusado; completo verifica SHA-256', async () => {
  const bad = await buildBackup({ presetBank48: new Uint8Array(48) });
  assert.equal((await verifyBackup(bad)).ok, false);
  const good = await buildBackup({ presetBank48: new Uint8Array(48), irSectors: Array.from({ length: 8 }, () => new Uint8Array(4096)) });
  assert.equal((await verifyBackup(good)).ok, true);
  good.presetBank48 = 'AAAA'; assert.equal((await verifyBackup(good)).ok, false);
});
test('efeitos não nativos são marcados', () => {
  assert.equal(effectStatus('octaver').native, false);
  assert.equal(effectStatus('delay').native, true);
  assert.ok(validateSlot({ ...newSlot(1), reservedEffect: 'wah' }).some((m) => /não disponível/.test(m)));
});

test('C longo liga o tap tempo; toques em C so marcam o tempo e nao trocam de slot; C longo desliga', () => {
  const { f, ev } = mk(); f.mode = MODES.MODIFICADO;
  f.press('C', 0); run(f, 0, 800); f.release('C', 850); // liga
  assert.equal(f.tapMode, true);
  for (const t of [1000, 1300, 1600]) { f.press('C', t); f.release('C', t + 40); }
  run(f, 1600, 2400);
  assert.equal(ev.filter((e) => e.type === 'tap').length, 3);
  assert.equal(ev.filter((e) => e.type === 'slot').length, 0);
  f.press('A', 3000); f.release('A', 3040); run(f, 3000, 3500); // A sai do tap sem trocar de slot
  assert.equal(f.tapMode, false);
  assert.equal(ev.filter((e) => e.type === 'slot').length, 0);
  f.press('A', 4000); f.release('A', 4040); run(f, 4000, 4500); // fora do tap, A volta a escolher slot
  assert.equal(ev.filter((e) => e.type === 'slot').at(-1).slot, 1);
});
