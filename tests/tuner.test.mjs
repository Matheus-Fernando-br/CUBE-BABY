import test from 'node:test';
import assert from 'node:assert/strict';
import { noteFromFreq, detectPitch } from '../app/tuner.js';

const sine = (f, sr = 48000, n = 2048, amp = 0.5) => Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / sr));
test('noteFromFreq: notas e cents', () => {
  assert.deepEqual([noteFromFreq(440).name, noteFromFreq(440).octave, noteFromFreq(440).cents], ['A', 4, 0]);
  const e2 = noteFromFreq(82.41); assert.equal(e2.name, 'E'); assert.equal(e2.octave, 2); assert.ok(Math.abs(e2.cents) <= 1);
  assert.ok(noteFromFreq(445).cents > 15); assert.ok(noteFromFreq(435).cents < -15);
});
test('detectPitch acha as cordas da guitarra (E2 A2 D3 G3 B3 E4)', () => {
  for (const f of [82.41, 110, 146.83, 196, 246.94, 329.63]) { const d = detectPitch(sine(f), 48000); assert.ok(d && Math.abs(d - f) / f < 0.01, `${f} -> ${d}`); }
});
test('detectPitch: silencio e ruido nao dao nota', () => {
  assert.equal(detectPitch(new Float32Array(2048), 48000), null);
  let s = 1; const noise = Float32Array.from({ length: 2048 }, () => { s = (s * 16807) % 2147483647; return (s / 2147483647 - 0.5) * 0.6; });
  assert.equal(detectPitch(noise, 48000), null);
});
