import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { buildIrSector, parseIrSector, validateIrSector, convertIr } from '../app/ir.js';

test('setor: monta e le no formato real (marca, nivel, 512 float32, cauda zerada)', () => {
  const x = new Float32Array(512).map((_, i) => Math.cos(i / 7) * Math.exp(-i / 100));
  const s = buildIrSector(x, { level: 0.74, presence: 1 });
  assert.equal(s.length, 4096); assert.equal(validateIrSector(s).ok, true);
  const p = parseIrSector(s); assert.equal(p.presence, 1); assert.ok(Math.abs(p.level - 0.74) < 1e-6); assert.deepEqual(Array.from(p.samples), Array.from(x));
  assert.ok(s.subarray(2056).every((b) => b === 0));
});
test('setor invalido: marca estranha, cauda suja, silencio', () => {
  const x = new Float32Array(512).fill(0.5);
  const s = buildIrSector(x); s[0] = 9; assert.equal(validateIrSector(s).ok, false);
  const t = buildIrSector(x); t[4000] = 1; assert.equal(validateIrSector(t).ok, false);
  assert.equal(validateIrSector(buildIrSector(new Float32Array(512))).ok, false);
});
test('convertIr gera setor valido com pico ~0.97', () => {
  const frames = 2048, samples = Float32Array.from({ length: frames }, (_, i) => Math.sin(i / 5) * Math.exp(-i / 300));
  const sec = convertIr({ samples, rate: 48000, channels: 1, bits: 24, frames });
  const v = validateIrSector(sec); assert.equal(v.ok, true); assert.ok(Math.abs(v.peak - 0.97) < 0.01);
});
test('os 8 setores REAIS do backup sao reconstruidos byte a byte (se o backup local existir)', { skip: !existsSync('backups/cubebaby-backup-original-20261209.json') }, () => {
  const b = JSON.parse(readFileSync('backups/cubebaby-backup-original-20261209.json', 'utf8'));
  b.irSectors.forEach((s) => { const u = new Uint8Array(Buffer.from(s, 'base64')); const p = parseIrSector(u); assert.equal(validateIrSector(u).ok, true); assert.deepEqual(Array.from(buildIrSector(p.samples, { level: p.level, presence: p.presence })), Array.from(u)); });
});
