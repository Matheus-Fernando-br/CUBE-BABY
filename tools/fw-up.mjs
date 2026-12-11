// Ferramenta OFFLINE para o arquivo de atualizacao .up da Cube Baby. Nao fala com a pedaleira e nao grava nada nela.
//   node tools/fw-up.mjs verify <arquivo.up>
//   node tools/fw-up.mjs build <hlkj-hdr.bin> <codigo-C00000.bin> <modelo.up> <saida.up>
//
// Formato (deduzido do cubebaby_A_20220706.up e conferido na pedaleira em 2026-12-11):
//   0x000  cabecalho "CONFIG\0\x01" (0x100 B). u32@0x10 = tamanho do resto; u16@0x14 = CRC do resto; u32@0x48 = tamanho total.
//   0x100  imagem da flash, comecando pelo cabecalho "HLKJ" (0xC4 B). Na pedaleira essa imagem aparece em 0xBFFF3C
//          (o codigo em 0xC00000 = imagem + 0xC4) e, a partir de 0x60000, tambem na leitura da memoria 0.
//   HLKJ   u32@0x0C deslocamento, u32@0x10 tamanho, u16@0x14 (e @0x24) CRC do trecho de boot;
//          u16@0x5C CRC de HLKJ[0..0x5C]; u16@0x7C CRC do trecho [0x3000, +0x4000).
//   Todos os CRC sao CRC-16/CCITT-FALSE (poly 0x1021, inicio 0xFFFF).
//   Os 8 IRs (0x69000-0x71000) ficam DENTRO da imagem: gravar um .up substitui os IRs.
import { readFileSync, writeFileSync } from 'node:fs';

export function crc16(buf, crc = 0xffff) {
  for (const b of buf) {
    crc ^= b << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

const u16 = (b, o) => b[o] | (b[o + 1] << 8);
const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const put16 = (b, o, v) => { b[o] = v & 0xff; b[o + 1] = (v >> 8) & 0xff; };

export function checkUp(up) {
  const r = [];
  const ok = (name, got, want) => r.push({ name, ok: got === want, got: got.toString(16), want: want.toString(16) });
  ok('assinatura CONFIG', Buffer.from(up.subarray(0, 6)).toString('latin1') === 'CONFIG' ? 1 : 0, 1);
  ok('tamanho @0x10', u32(up, 0x10), up.length - 0x100);
  ok('tamanho total @0x48', u32(up, 0x48), up.length);
  ok('CRC CONFIG @0x14', crc16(up.subarray(0x100)), u16(up, 0x14));
  const h = up.subarray(0x100);
  ok('assinatura HLKJ', Buffer.from(h.subarray(0, 4)).toString('latin1') === 'HLKJ' ? 1 : 0, 1);
  ok('CRC HLKJ @0x5C', crc16(h.subarray(0, 0x5c)), u16(h, 0x5c));
  const off = u32(h, 0x0c), len = u32(h, 0x10);
  ok('CRC boot @0x14', crc16(h.subarray(off, off + len)), u16(h, 0x14));
  ok('CRC boot (copia) @0x24', u16(h, 0x24), u16(h, 0x14));
  ok('CRC trecho 0x3000 @0x7C', crc16(h.subarray(0x3000, 0x7000)), u16(h, 0x7c));
  return r;
}

export function buildUp(hlkj, code, model) {
  if (hlkj.length !== 0xc4) throw new Error('cabecalho HLKJ deve ter 0xC4 bytes');
  const size = u32(model, 0x10); // mesmo tamanho de imagem do modelo (conferido: a da pedaleira termina no mesmo ponto)
  const img = Buffer.concat([hlkj, code]).subarray(0, size);
  if (img.length !== size) throw new Error('copia do codigo curta demais');
  const out = Buffer.concat([Buffer.from(model.subarray(0, 0x100)), img]);
  put16(out, 0x14, crc16(out.subarray(0x100)));
  return out;
}

const [, , cmd, ...args] = process.argv;
if (cmd === 'verify') {
  const r = checkUp(readFileSync(args[0]));
  for (const x of r) console.log(`${x.ok ? 'OK  ' : 'FALHA'} ${x.name}: ${x.got} (esperado ${x.want})`);
  process.exitCode = r.every((x) => x.ok) ? 0 : 1;
} else if (cmd === 'build') {
  const [hdr, code, model, out] = args;
  const up = buildUp(readFileSync(hdr), readFileSync(code), readFileSync(model));
  writeFileSync(out, up);
  console.log(`gerado ${out} (${up.length} B)`);
} else if (cmd) {
  console.log('uso: node tools/fw-up.mjs verify <arquivo.up> | build <hlkj.bin> <codigo.bin> <modelo.up> <saida.up>');
}
