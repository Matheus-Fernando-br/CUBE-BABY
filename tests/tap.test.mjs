import test from 'node:test';
import assert from 'node:assert/strict';
import { TapTempo, delayStepFromMs } from '../app/tap.js';
test('tap tempo: media dos intervalos e reinicio apos pausa', () => {
  const t = new TapTempo(); assert.equal(t.tap(0), null);
  t.tap(500); const r = t.tap(1000); assert.equal(r.ms, 500); assert.equal(r.bpm, 120);
  const r2 = t.tap(1000 + 5000); assert.equal(r2, null); // pausa longa reinicia
});
test('passo do delay fica entre 0 e 31', () => { assert.equal(delayStepFromMs(0), 0); assert.ok(delayStepFromMs(5000) <= 31); assert.ok(delayStepFromMs(500) > 0 && delayStepFromMs(500) < 31); });
test('escala real do delay: 50 ms = 0, 340 ms = 31, 500 ms vira colcheia (250 ms)', () => {
  assert.equal(delayStepFromMs(50), 0); assert.equal(delayStepFromMs(340), 31); assert.equal(delayStepFromMs(500), delayStepFromMs(250)); assert.equal(delayStepFromMs(250), 21);
});
