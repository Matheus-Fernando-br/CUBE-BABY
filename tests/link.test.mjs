import test from 'node:test';
import assert from 'node:assert/strict';
import { MidiLink } from '../app/midi.js';
import { parse, build, MSG, decodePresetBank } from '../app/protocol.js';

// Dispositivo simulado: memoria deterministica, responde nameVersion e readMemory como o projeto de referencia descreve.
function fakeDevice(link, { failAt = null } = {}) {
  const mem = (t, a) => ((t * 31 + a * 7) & 0xff);
  const sent = [];
  link.input = { name: 'SINCO-CubeBaby' }; link.output = { name: 'SINCO-CubeBaby', send(bytes) {
    sent.push(bytes);
    const p = parse(bytes); let resp;
    if (p.type === MSG.NAME_VERSION) resp = build(MSG.NAME_VERSION, [...Array.from('Cube Baby       ', (c) => c.charCodeAt(0)), 1, 2, 3]);
    else if (p.type === MSG.READ) {
      const c = p.content, t = c[0], addr = c[1] | (c[2] << 8) | (c[3] << 16) | (c[4] << 24), len = c[5] | (c[6] << 8);
      if (failAt === addr) return; // sem resposta
      resp = build(MSG.READ, [t, ...c.slice(1, 8), ...Array.from({ length: len }, (_, i) => mem(t, addr + i))]);
    }
    if (resp) setTimeout(() => link.waiter && link.waiter(Uint8Array.from(resp)), 0);
  } };
  return sent;
}

test('leitura completa simulada: 48 B + 8 x 4096 B, so mensagens de leitura', async () => {
  const link = new MidiLink(() => {}); const sent = fakeDevice(link);
  const r = await link.readAll(false);
  assert.equal(r.bank.length, 48); assert.equal(r.ir.length, 8); assert.ok(r.ir.every((s) => s.length === 4096));
  assert.equal(r.nameVersion.name.trim(), 'Cube Baby');
  assert.ok(sent.every((b) => [MSG.NAME_VERSION, MSG.READ].includes(parse(b).type)), 'nenhuma escrita/erase enviada');
  assert.equal(decodePresetBank(Array.from(r.bank)).length, 3);
});
test('porta sem assinatura: leitura bloqueada sem confirmacao', async () => {
  const link = new MidiLink(() => {}); fakeDevice(link); link.input.name = 'Outro'; link.output.name = 'Outro';
  await assert.rejects(() => link.readAll(false), /bloqueado/);
  await link.readAll(true); // com confirmacao explicita funciona
});
test('timeout aborta a leitura (cabo desconectado)', async () => {
  const link = new MidiLink(() => {}); fakeDevice(link, { failAt: 0x69000 + 128 });
  link.request = ((orig) => (b, c) => orig.call(link, b, c, 50))(link.request);
  await assert.rejects(() => link.readAll(false), /timeout/);
});
test('escrita enviada pelo link e sempre bloqueada', () => {
  const link = new MidiLink(() => {}); const sent = fakeDevice(link);
  link.readOnly = false; link.backupComplete = true; link.boardRevision = 'MB V13'; link.vid = 1; link.pid = 2;
  assert.equal(link.send(build(MSG.WRITE, [5, 0, 0, 0, 0, 1, 0, 0, 7]), true), false);
  assert.equal(sent.length, 0);
});
