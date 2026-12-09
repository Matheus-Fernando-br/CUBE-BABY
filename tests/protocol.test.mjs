import test from 'node:test';
import assert from 'node:assert/strict';
import { encode7, decode7, build, parse, parseResponse, readMemory, writeMemory, requestNameVersion, classifyOutgoing, decodePresetBank } from '../app/protocol.js';
import { authorizeSend } from '../app/safety.js';

// Vetores de teste extraidos de pferreir/cuvave-midi (src/parser.rs, mod tests)
const CLEAR1 = [0x00, 0x59, 0x22, 0x09, 0x00, 0x00, 0x05, 0x09, 0x00, 0x00, 0x80, 0x01, 0x00, 0x00, 0x01, 0x6f];
const ENC1 = [0x0, 0x32, 0x9, 0x49, 0x0, 0x0, 0x40, 0x2, 0x9, 0x0, 0x0, 0x0, 0x18, 0x0, 0x0, 0x0, 0x1, 0x5e, 0x01];

test('encode7/decode7 batem com vetores do projeto de referencia', () => {
  assert.deepEqual(encode7(CLEAR1), ENC1);
  assert.deepEqual(decode7(ENC1), CLEAR1);
  assert.deepEqual(encode7([0x00, 0x59, 0x11, 0x00, 0x00, 0x00, 0xff]), [0x00, 0x32, 0x45, 0x00, 0x00, 0x00, 0x40, 0x7f, 0x00]);
});
test('Init de referencia e reconhecido', () => {
  const r = parseResponse([240, 0, 50, 1, 0, 0, 0, 64, 127, 0, 247]);
  assert.equal(r.ok, true); assert.equal(r.kind, 'init');
});
test('round-trip de leitura e de requestNameVersion; tudo 7-bit', () => {
  const m = readMemory(5, 0, 48);
  assert.ok(m.slice(1, -1).every((b) => b < 0x80));
  const p = parse(m); assert.deepEqual(p.content, [5, 0, 0, 0, 0, 48, 0, 0]);
  assert.equal(parse(requestNameVersion()).type, 0x11);
});
test('checksum adulterado e rejeitado', () => {
  const m = readMemory(5, 0, 48); m[m.length - 3] ^= 0x01;
  assert.equal(parse(m).ok, false);
});
test('classificacao: leitura ok; escrita/tipo desconhecido nao', () => {
  assert.equal(classifyOutgoing(readMemory(5, 0, 48)).kind, 'read');
  assert.equal(classifyOutgoing(readMemory(0, 0x69000, 128)).kind, 'read');
  assert.equal(classifyOutgoing(readMemory(5, 0, 4096)).kind, 'write-or-unknown');
  assert.equal(classifyOutgoing(writeMemory(5, 0, [1, 2, 3])).kind, 'write-or-unknown');
  assert.equal(classifyOutgoing([0xf0, 1, 2, 0xf7]).kind, 'invalid');
});
test('safety: leitura permitida so com porta reconhecida e sem escrita; escrita sempre bloqueada', () => {
  const ok = { readOnly: true, portMatches: true };
  assert.equal(authorizeSend(readMemory(5, 0, 48), ok).allowed, true);
  assert.equal(authorizeSend(readMemory(5, 0, 48), { readOnly: true, portMatches: false }).allowed, false);
  assert.equal(authorizeSend(writeMemory(5, 0, [1]), { ...ok, identity: { ok: true }, backupComplete: true, userConfirmed: true, readOnly: false }).allowed, false);
});
test('decodePresetBank', () => {
  const bank = Array.from({ length: 48 }, (_, i) => i);
  const [a, b] = decodePresetBank(bank); assert.equal(a.gain, 1); assert.equal(b.type, 16);
});

import { classifyOutgoing as _co, writeMemory as _wm, LIVE as _L, liveOff as _lo } from '../app/protocol.js';
import { authorizeSend as _az } from '../app/safety.js';
test('estado ao vivo: so preset ativo (0..2), modo (0/1) e estrutura LIVE valida', () => {
  assert.equal(_co(_wm(4, _lo(_L.PRESET), [1])).kind, 'write-live');
  assert.equal(_co(_wm(4, _lo(_L.PRESET), [3])).kind, 'write-or-unknown');
  assert.equal(_co(_wm(4, _lo(_L.MODE), [2])).kind, 'write-or-unknown');
  assert.equal(_co(_wm(4, _lo(_L.PRESET) + 2, [0])).kind, 'write-or-unknown');
  assert.equal(_co(_wm(4, _lo(_L.STRUCT), [4, 2, 12, 6, 13, 100, 14, 7, 6, 7, 1, 1, 1])).kind, 'write-live-struct');
  assert.equal(_co(_wm(4, _lo(_L.STRUCT), [99, 2, 12, 6, 13, 100, 14, 7, 6, 7, 1, 1, 1])).kind, 'write-or-unknown');
  const f = _wm(4, _lo(_L.PRESET), [0]);
  assert.equal(_az(f, { signatureSeen: false, userConfirmed: true }).allowed, false);
  assert.equal(_az(f, { signatureSeen: true, userConfirmed: true }).allowed, true);
});
