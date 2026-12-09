import test from 'node:test';
import assert from 'node:assert/strict';
import { MidiLink } from '../app/midi.js';
import { parse, build, MSG, decodePresetBank, validateBank, encodePresetBank, writeMemory, eraseMemory } from '../app/protocol.js';

// Dispositivo simulado: memoria deterministica, responde nameVersion e readMemory como o projeto de referencia descreve.
function fakeDevice(link, { failAt = null, persist = true, bank = null } = {}) {
  const store = new Map();
  if (bank) bank.forEach((v, i) => store.set(`5:${i}`, v));
  const mem = (t, a) => (store.has(`${t}:${a}`) ? store.get(`${t}:${a}`) : ((t * 31 + a * 7) & 0xff));
  const sent = [];
  link.input = { name: 'SINCO-CubeBaby' }; link.output = { name: 'SINCO-CubeBaby', send(bytes) {
    sent.push(bytes);
    const p = parse(bytes); let resp;
    if (p.type === MSG.NAME_VERSION) resp = build(MSG.NAME_VERSION, [...Array.from('SINCO-CubeBaby  ', (c) => c.charCodeAt(0)), 1, 2, 3]);
    else if (p.type === MSG.READ) {
      const c = p.content, t = c[0], addr = c[1] | (c[2] << 8) | (c[3] << 16) | (c[4] << 24), len = c[5] | (c[6] << 8);
      if (failAt === addr) return; // sem resposta
      resp = build(MSG.READ, [t, ...c.slice(1, 8), ...Array.from({ length: len }, (_, i) => mem(t, addr + i))]);
    }
    else if (p.type === MSG.WRITE) {
      const c = p.content, t = c[0], addr = c[1] | (c[2] << 8) | (c[3] << 16) | (c[4] << 24), data = c.slice(8);
      if (persist) data.forEach((v, i) => store.set(`${t}:${addr + i}`, v));
      resp = build(MSG.INIT_ACK, [0x7f]);
    }
    if (resp) setTimeout(() => link.waiter && link.waiter(Uint8Array.from(resp)), 0);
  } };
  return sent;
}

test('leitura completa simulada: 48 B + 8 x 4096 B, so mensagens de leitura', async () => {
  const link = new MidiLink(() => {}); const sent = fakeDevice(link);
  const r = await link.readAll(false);
  assert.equal(r.bank.length, 48); assert.equal(r.ir.length, 8); assert.ok(r.ir.every((s) => s.length === 4096));
  assert.equal(r.nameVersion.name.trim(), 'SINCO-CubeBaby');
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
test('escrita fora do banco enviada pelo link e bloqueada', () => {
  const link = new MidiLink(() => {}); const sent = fakeDevice(link);
  link.readOnly = false; link.backupComplete = true; link.boardRevision = 'MB V13'; link.vid = 1; link.pid = 2;
  assert.equal(link.send(build(MSG.WRITE, [5, 0, 0, 0, 0, 1, 0, 0, 7]), true), false);
  assert.equal(sent.length, 0);
});

// ---- Escrita do banco A/B/C (unica escrita liberada) ----
const goodBank = () => Uint8Array.from([4,2,12,6,13,100,14,7,6,7,1,1,1,0,0,0, 4,7,15,12,74,47,19,14,8,8,1,1,1,0,0,0, 6,6,14,3,25,21,5,14,8,2,1,1,1,0,0,0]);
async function ready(opts) {
  const link = new MidiLink(() => {}); const sent = fakeDevice(link, { bank: goodBank(), ...opts });
  link.readOnly = false; link.signatureSeen = true; link.lastBank = goodBank(); link.backupComplete = true; return { link, sent };
}
const writes = (sent) => sent.filter((b) => parse(b).type === MSG.WRITE);
test('gravar banco: confirma ACK, le de volta e atualiza o estado', async () => {
  const { link, sent } = await ready();
  const next = goodBank(); next[36] = 26;
  const r = await link.writeBank(next, true);
  assert.equal(r.verified, true); assert.equal(r.after[36], 26); assert.equal(writes(sent).length, 1);
  assert.equal(link.lastBank[36], 26);
});
test('gravar banco: bloqueios (somente leitura, sem backup, sem confirmacao, sem leitura previa)', async () => {
  let { link, sent } = await ready(); link.readOnly = true;
  await assert.rejects(() => link.writeBank(goodBank(), true), /bloqueado|envio/); assert.equal(writes(sent).length, 0);
  ({ link, sent } = await ready()); link.backupComplete = false;
  await assert.rejects(() => link.writeBank(goodBank(), true), /bloqueado|envio/); assert.equal(writes(sent).length, 0);
  ({ link, sent } = await ready());
  await assert.rejects(() => link.writeBank(goodBank(), false), /bloqueado|envio/); assert.equal(writes(sent).length, 0);
  const l2 = new MidiLink(() => {}); fakeDevice(l2);
  await assert.rejects(() => l2.writeBank(goodBank(), true), /leia a pedaleira/);
});
test('gravar banco: valores fora dos limites sao recusados antes de enviar', async () => {
  const { link, sent } = await ready(); const bad = goodBank(); bad[1] = 9; // gain max 7
  assert.equal(validateBank(bad).ok, false);
  await assert.rejects(() => link.writeBank(bad, true), /invalido/); assert.equal(writes(sent).length, 0);
});
test('gravar banco: se a pedaleira nao persistir, reverte e acusa', async () => {
  const { link } = await ready({ persist: false }); const next = goodBank(); next[1] = 3;
  await assert.rejects(() => link.writeBank(next, true), /restaurado e verificado|ATENCAO/);
});
test('gravar banco: aborta se o banco mudou na pedaleira desde a leitura', async () => {
  const { link, sent } = await ready(); link.lastBank[0] = 5;
  await assert.rejects(() => link.writeBank(goodBank(), true), /mudou na pedaleira/); assert.equal(writes(sent).length, 0);
});
test('erase, escrita em outro endereco/tamanho e IR continuam bloqueados mesmo com tudo liberado', async () => {
  const { link, sent } = await ready(); const before = sent.length;
  for (const f of [eraseMemory(5, 0), writeMemory(0, 0x69000, [1, 2, 3]), writeMemory(5, 0x80000000, [1]), writeMemory(5, 0, new Array(47).fill(1)), writeMemory(5, 16, new Array(48).fill(1))]) assert.equal(link.send(f, true), false);
  assert.equal(sent.length, before);
});
test('encodePresetBank preserva bytes finais e aplica campos', () => {
  const ps = decodePresetBank(Array.from(goodBank())); ps[1].raw[14] = 9; ps[1].volume = 50;
  const out = encodePresetBank(ps); assert.equal(out[16 + 14], 9); assert.equal(out[16 + 5], 50); assert.equal(out.length, 48);
});
